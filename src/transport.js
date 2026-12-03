// How bytes reach one claude process. A Worker holds one transport and never
// looks at which kind it is; both are EventEmitters with the same surface:
//   write(str)                   to claude's stdin
//   kill()                       stop claude
//   writable                     whether a write() can still be delivered
//   'data'   (Buffer)            claude's stdout
//   'stderr' (string)            claude's stderr
//   'note'   (string)            something about the link itself worth showing the user
//   'exit'   (code, spawnError)  exactly once, and nothing after it
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { resolveClaudeCommand } from './claude-bin.js';
import { pidAlive, readJson, writePromptFile } from './util/sys.js';

const CLAUDE = resolveClaudeCommand();
const HOST_JS = fileURLToPath(new URL('./host.js', import.meta.url));

// Feed it chunks, get whole lines (trimmed, empty ones dropped).
export function lineSplitter(onLine) {
  const decoder = new StringDecoder('utf8');
  let buf = '';
  return chunk => {
    buf += decoder.write(chunk);
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) onLine(line);
    }
  };
}

// The command for a claude launch: { bin, args, shell }.
function claudeCommand(name, args, systemPrompt) {
  if (CLAUDE) {
    // no shell: argv is passed exactly, multi-line prompts included
    if (systemPrompt) args = [...args, '--append-system-prompt', systemPrompt];
    return { bin: CLAUDE.cmd, args: [...CLAUDE.pre, ...args], shell: false };
  }
  // shell fallback: cmd.exe cuts arguments at the first newline, so the
  // system prompt goes in a file and every remaining arg is single-line
  if (systemPrompt) args = [...args, '--append-system-prompt-file', writePromptFile(name, systemPrompt)];
  return { bin: 'claude', args, shell: true };
}

// claude is our child: it dies with skylla.
export class DirectTransport extends EventEmitter {
  constructor({ name, cwd, args, systemPrompt, env }) {
    super();
    const c = claudeCommand(name, args, systemPrompt);
    this.proc = c.shell
      // cmd.exe quoting: embedded quotes become "" so no arg can break out of its quotes
      ? spawn(c.bin, c.args.map(a => `"${String(a).replace(/"/g, '""')}"`), { cwd, shell: true, windowsHide: true, env })
      : spawn(c.bin, c.args, { cwd, windowsHide: true, env });
    this.exited = false;
    this.proc.on('error', err => this.exit(1, err));
    this.proc.on('close', code => this.exit(code));
    this.proc.stdin.on('error', () => {}); // suppress EPIPE on dying process
    this.proc.stdout.on('data', d => this.emit('data', d));
    this.proc.stderr.on('data', d => this.emit('stderr', String(d)));
  }

  get writable() { return !this.exited && !!this.proc.stdin?.writable; }

  write(str) { if (this.writable) this.proc.stdin.write(str); }

  kill() { this.proc.kill(); }

  // a failed spawn reports both 'error' and 'close': only the first counts
  exit(code, spawnError) {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', code, spawnError);
  }
}

// A detached host.js owns claude and serves it on a named pipe, so the session
// survives skylla restarts. Protocol: see host.js.
export class HostedTransport extends EventEmitter {
  // Start a new host around a claude launch.
  static launch({ name, cwd, args, systemPrompt, env, hostsDir }) {
    const c = claudeCommand(name, args, systemPrompt); // the host itself falls back to a shell spawn
    mkdirSync(hostsDir, { recursive: true });
    const cfgFile = join(hostsDir, `${name}.json`);
    const metaFile = join(hostsDir, `${name}.meta.json`);
    const pipe = '\\\\.\\pipe\\skylla-' + process.pid + '-' + name + '-' + Date.now();
    writeFileSync(cfgFile, JSON.stringify({ pipe, meta: metaFile, cwd, args: c.args, name, bin: c.bin }));
    spawn(process.execPath, [HOST_JS, cfgFile], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
    return new HostedTransport({ pipe, metaFile });
  }

  // Connect to a host that survived a skylla restart (meta = its <name>.meta.json).
  static attach({ name, hostsDir, meta }) {
    return new HostedTransport({
      pipe: meta.pipe, metaFile: join(hostsDir, `${name}.meta.json`), hostPid: meta.pid, claudePid: meta.claudePid,
    });
  }

  constructor({ pipe, metaFile, hostPid = null, claudePid = null }) {
    super();
    this.pipe = pipe;
    this.metaFile = metaFile;
    this.hostPid = hostPid;
    this.claudePid = claudePid;
    this.sock = null;
    this.outq = [];         // lines written while (re)connecting, delivered on connect
    this.backoff = 500;
    this.lostNoted = false;
    this.exited = false;
    this.connect(Date.now() + 5000); // the pipe appears once the host is up
  }

  // while connecting or reconnecting, writes are queued rather than refused
  get writable() { return !this.exited; }

  write(str) {
    if (this.exited) return;
    const line = JSON.stringify({ t: 'i', d: Buffer.from(str).toString('base64') }) + '\n';
    if (this.sock?.writable) this.sock.write(line);
    else this.outq.push(line);
  }

  kill() {
    const line = JSON.stringify({ t: 'kill' }) + '\n';
    if (this.sock?.writable) { this.sock.write(line); return; }
    // no link to ask over: go by the pids the host published
    this.readMeta();
    if (!this.hostPid) { this.outq.push(line); return; } // host still starting
    try { if (this.claudePid) process.kill(this.claudePid); } catch { /* gone */ }
    try { process.kill(this.hostPid); } catch { /* gone */ }
  }

  // Connect to the host's pipe, retrying every 150ms until `until`.
  connect(until) {
    if (this.exited) return;
    const sock = net.connect(this.pipe);
    let up = false;
    sock.on('error', () => {
      if (up || this.exited) return;
      if (Date.now() < until) setTimeout(() => this.connect(until), 150);
      else this.linkLost();
    });
    sock.on('connect', () => {
      up = true;
      if (this.exited) { sock.destroy(); return; }
      this.sock = sock;
      this.backoff = 500;
      this.lostNoted = false;
      for (const line of this.outq.splice(0)) sock.write(line);
      sock.on('data', lineSplitter(line => this.onEnvelope(line)));
      sock.on('close', () => { if (this.sock === sock) this.linkLost(); });
    });
  }

  onEnvelope(line) {
    if (this.exited) return;
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.t === 'o') this.emit('data', Buffer.from(m.d, 'base64'));
    else if (m.t === 'e') this.emit('stderr', String(Buffer.from(m.d, 'base64')));
    else if (m.t === 'gap') this.emit('note', 'output gap: host buffer overflowed while detached');
    else if (m.t === 'x') this.exit(m.code);
  }

  // The host's meta file, if it is still ours (a newer host for the same name
  // reuses the path). Refreshes the pids from it.
  readMeta() {
    const meta = readJson(this.metaFile);
    if (meta?.pipe !== this.pipe) return null;
    this.hostPid = meta.pid;
    this.claudePid = meta.claudePid;
    return meta;
  }

  // Pipe dropped (or never came up) without an exit envelope: host alive -> reconnect, dead -> abrupt exit.
  linkLost() {
    if (this.exited) return;
    this.sock = null;
    const meta = this.readMeta();
    if (meta && pidAlive(meta.pid)) {
      if (!this.lostNoted) { this.lostNoted = true; this.emit('note', 'host link lost - reconnecting'); }
      this.backoff = Math.min(this.backoff * 2, 10_000);
      setTimeout(() => this.connect(0), this.backoff);
    } else {
      this.exit(null);
    }
  }

  exit(code) {
    if (this.exited) return;
    this.exited = true;
    this.sock?.destroy();
    this.emit('exit', code);
  }
}
