import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { pidAlive, readJson as readMeta } from '../util/sys.js';

const HOST_JS = fileURLToPath(new URL('../host.js', import.meta.url));

// One transport per session. host.js uses the legacy claudePid field on disk.
export class ProcessTransport extends EventEmitter {
  constructor({ name, cwd, hostsDir, direct }) {
    super();
    Object.assign(this, { name, cwd, hostsDir, direct });
  }

  launch({ bin, args, env, shell = false }) {
    if (!this.direct) return this.launchHosted(bin, args, env);
    const proc = this.proc = spawn(bin, args, { cwd: this.cwd, windowsHide: true, env, shell });
    proc.on('error', err => this.emit('diagnostic', '[skylla] spawn error: ' + err.message));
    proc.stdin.on('error', () => {}); // EPIPE during shutdown
    proc.stdout.on('data', d => this.emit('data', d));
    proc.stderr.on('data', d => this.emit('diagnostic', String(d).trim()));
    proc.on('close', code => {
      this.proc = null;
      this.emit('exit', { code });
    });
  }

  launchHosted(bin, args, env) {
    mkdirSync(this.hostsDir, { recursive: true });
    const cfgFile = join(this.hostsDir, `${this.name}.json`);
    const metaFile = join(this.hostsDir, `${this.name}.meta.json`);
    const pipe = '\\\\.\\pipe\\skylla-' + process.pid + '-' + this.name + '-' + Date.now();
    writeFileSync(cfgFile, JSON.stringify({ pipe, meta: metaFile, cwd: this.cwd, args, name: this.name, bin }));
    spawn(process.execPath, [HOST_JS, cfgFile], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
    this.openLink({ pipe, metaFile });
  }

  attach(meta) {
    this.openLink({ pipe: meta.pipe, metaFile: join(this.hostsDir, `${this.name}.meta.json`), hostPid: meta.pid, claudePid: meta.claudePid });
  }

  // Drop only this connection when another dashboard takes ownership.
  detach() {
    const link = this.link;
    this.link = null;
    this.proc = null;
    link?.sock?.destroy();
  }

  openLink(l) {
    const link = { ...l, sock: null, outq: [], backoff: 500 };
    this.link = link;
    this.proc = { hosted: true, kill: () => this.killHost(link) };
    this.connectLink(link, Date.now() + 5000);
  }

  // Connect to the host's pipe, retrying every 150ms until `until` (the pipe appears once the host is up).
  connectLink(link, until) {
    if (this.link !== link) return;
    const sock = net.connect(link.pipe);
    let up = false;
    sock.on('error', () => {
      if (up || this.link !== link) return;
      if (Date.now() < until) setTimeout(() => this.connectLink(link, until), 150);
      else this.linkLost(link);
    });
    sock.on('connect', () => {
      up = true;
      if (this.link !== link) { sock.destroy(); return; }
      link.sock = sock;
      link.backoff = 500;
      link.lostNoted = false;
      link.decoder = new StringDecoder('utf8');
      link.buf = '';
      for (const line of link.outq.splice(0)) sock.write(line);
      sock.on('data', d => this.onHostData(link, d));
      sock.on('close', () => { if (this.link === link && link.sock === sock) this.linkLost(link); });
    });
  }

  onHostData(link, chunk) {
    link.buf += link.decoder.write(chunk);
    let idx;
    while ((idx = link.buf.indexOf('\n')) >= 0) {
      const line = link.buf.slice(0, idx).trim();
      link.buf = link.buf.slice(idx + 1);
      if (!line || this.link !== link) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.t === 'o') this.emit('data', Buffer.from(m.d, 'base64'));
      else if (m.t === 'e') { this.emit('diagnostic', String(Buffer.from(m.d, 'base64')).trim()); }
      else if (m.t === 'gap') this.emit('diagnostic', '[skylla] output gap: host buffer overflowed while detached');
      else if (m.t === 'x') this.hostExit(link, m.code);
    }
  }

  // Pipe dropped (or never came up) without an exit envelope: host alive -> reconnect, dead -> abrupt exit.
  linkLost(link) {
    if (this.link !== link) return;
    link.sock = null;
    const meta = readMeta(link.metaFile);
    if (meta && meta.pipe === link.pipe && pidAlive(meta.pid)) {
      link.hostPid = meta.pid; link.claudePid = meta.claudePid;
      if (!link.lostNoted) { link.lostNoted = true; this.emit('diagnostic', '[skylla] host link lost - reconnecting'); }
      link.backoff = Math.min(link.backoff * 2, 10_000);
      setTimeout(() => this.connectLink(link, 0), link.backoff);
    } else {
      this.hostExit(link, null);
    }
  }

  // Same as the direct proc 'close' handler.
  hostExit(link, code) {
    if (this.link !== link) return;
    this.link = null;
    link.sock?.destroy();
    this.proc = null;
    this.emit('exit', { code });
  }

  killHost(link) {
    if (link.sock?.writable) { link.sock.write(JSON.stringify({ t: 'kill' }) + '\n'); return; }
    const meta = readMeta(link.metaFile);
    if (meta?.pipe === link.pipe) { link.hostPid = meta.pid; link.claudePid = meta.claudePid; }
    if (!link.hostPid) { link.outq.push(JSON.stringify({ t: 'kill' }) + '\n'); return; } // host still starting
    try { if (link.claudePid) process.kill(link.claudePid); } catch { /* gone */ }
    try { process.kill(link.hostPid); } catch { /* gone */ }
  }

  get canWrite() { return this.direct ? !!this.proc?.stdin?.writable : !!this.link; }

  write(str) {
    if (!this.canWrite) return;
    if (this.direct) { this.proc.stdin.write(str); return; }
    const line = JSON.stringify({ t: 'i', d: Buffer.from(str).toString('base64') }) + '\n';
    if (this.link.sock?.writable) this.link.sock.write(line);
    else this.link.outq.push(line); // connecting/reconnecting: delivered on (re)attach
  }

  kill() { this.proc?.kill(); }
}
