// Session host: owns one claude process so it outlives skylla restarts.
// usage: node host.js <configFile>   config: { pipe, meta, cwd, args, name, bin? }
// Frozen and standalone: node: builtins only, no skylla imports.
// Protocol (NDJSON over the named pipe), host->client: {t:'o'|'e',d:b64} {t:'x',code} {t:'gap'}
// client->host: {t:'i',d:b64} {t:'kill'}
import { spawn } from 'node:child_process';
import net from 'node:net';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const MAX_BUF = 8 * 1024 * 1024;
const REATTACH_MS = 10 * 60_000;

process.on('uncaughtException', () => {}); // never die on a stray socket/pipe error

let client = null;
let queue = [], queued = 0, gap = false; // envelope lines held while detached
let child = null, exited = false, killing = false;

function out(obj) {
  const line = JSON.stringify(obj) + '\n';
  if (client?.writable) { client.write(line); return; }
  queue.push(line); queued += line.length;
  while (queued > MAX_BUF && queue.length) { queued -= queue.shift().length; gap = true; }
}

function writeMeta() {
  try {
    writeFileSync(cfg.meta, JSON.stringify({ pid: process.pid, claudePid: child?.pid ?? null, pipe: cfg.pipe, name: cfg.name, startedAt }));
  } catch { /* meta is best-effort */ }
}

function shutdown() {
  // a newer host for the same name may own the meta file by now: only remove ours
  try { if (JSON.parse(readFileSync(cfg.meta, 'utf8')).pid === process.pid) unlinkSync(cfg.meta); } catch { /* gone */ }
  process.exit(0);
}

function finishSoon() {
  setTimeout(() => { try { client?.end(); } catch { /* closing anyway */ } setTimeout(shutdown, 200); }, 100);
}

function launch(shell) {
  const bin = cfg.bin ?? 'claude';
  const p = shell
    // cmd.exe quoting: embedded quotes become "" so no arg can break out of its quotes
    ? spawn(bin, cfg.args.map(a => `"${String(a).replace(/"/g, '""')}"`), { cwd: cfg.cwd, shell: true, windowsHide: true })
    : spawn(bin, cfg.args, { cwd: cfg.cwd, windowsHide: true });
  child = p;
  p.on('error', err => {
    if (p !== child) return;
    if (!shell && err.code === 'ENOENT') { launch(true); writeMeta(); return; }
    out({ t: 'e', d: Buffer.from(`[host] spawn error: ${err.message}`).toString('base64') });
    onExit(1);
  });
  p.stdin.on('error', () => {});
  p.stdout.on('data', d => out({ t: 'o', d: d.toString('base64') }));
  p.stderr.on('data', d => out({ t: 'e', d: d.toString('base64') }));
  p.on('close', code => { if (p === child) onExit(code); });
}

function onExit(code) {
  if (exited) return;
  exited = true;
  out({ t: 'x', code });
  if (client) finishSoon();
  else setTimeout(shutdown, REATTACH_MS).unref?.();
  if (killing && !client) shutdown(); // killed on purpose and nobody listening: nothing to deliver
}

function onMessage(m) {
  if (m.t === 'i' && typeof m.d === 'string') {
    if (child?.stdin?.writable) child.stdin.write(Buffer.from(m.d, 'base64'));
  } else if (m.t === 'kill') {
    killing = true;
    if (exited) finishSoon();
    else try { child.kill(); } catch { /* already gone */ }
  }
}

const server = net.createServer(sock => {
  if (client) client.destroy(); // one client at a time: newest wins
  client = sock;
  sock.on('error', () => {});
  sock.on('close', () => { if (client === sock) client = null; });
  if (gap) sock.write(JSON.stringify({ t: 'gap' }) + '\n');
  for (const line of queue) sock.write(line);
  queue = []; queued = 0; gap = false;
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', d => {
    buf += d;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      onMessage(m);
    }
  });
  if (exited) finishSoon();
});
server.on('error', () => process.exit(1)); // pipe name taken / listen failed

const startedAt = Date.now();
server.listen(cfg.pipe, () => { launch(false); writeMeta(); });
