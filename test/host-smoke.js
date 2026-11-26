// Smoke test for src/host.js: spawn a host around a trivial node child,
// read its output over the pipe, kill it, check exit + meta cleanup.
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import assert from 'node:assert/strict';

const HOST = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'host.js');
const dir = mkdtempSync(join(tmpdir(), 'skylla-host-smoke-'));
const cfgFile = join(dir, 'smoke.json');
const meta = join(dir, 'smoke.meta.json');
const pipe = '\\\\.\\pipe\\skylla-smoke-' + process.pid + '-' + Date.now();
writeFileSync(cfgFile, JSON.stringify({
  pipe, meta, cwd: dir, name: 'smoke', bin: process.execPath,
  args: ['-e', "console.log('hi'); setTimeout(() => {}, 1500)"],
}));

const fail = msg => { console.error(`host-smoke: FAIL ${msg}`); process.exit(1); };
setTimeout(() => fail('timeout'), 10_000).unref();

const host = spawn(process.execPath, [HOST, cfgFile], { stdio: 'ignore', windowsHide: true });
host.on('error', e => fail(`host spawn: ${e.message}`));

const connect = () => new Promise(res => {
  const t0 = Date.now();
  const once = () => {
    const s = net.connect(pipe);
    s.once('connect', () => res(s));
    s.once('error', () => (Date.now() - t0 > 5000 ? fail('pipe never appeared') : setTimeout(once, 150)));
  };
  once();
});

const sock = await connect();
let buf = '', out = '', exit = null;
const seen = new Promise(res => {
  sock.setEncoding('utf8');
  sock.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.t === 'o') {
        out += Buffer.from(m.d, 'base64').toString();
        if (out.includes('hi')) sock.write(JSON.stringify({ t: 'kill' }) + '\n');
      } else if (m.t === 'x') { exit = m; res(); }
    }
  });
});
sock.on('error', () => {});

await seen;
assert.ok(out.includes('hi'), 'stdout relayed');
assert.ok(exit && 'code' in exit, 'exit envelope');
if (host.exitCode === null) await new Promise(res => host.once('exit', res));
assert.ok(!existsSync(meta), 'meta file removed');
console.log('host-smoke: ok');
process.exit(0);
