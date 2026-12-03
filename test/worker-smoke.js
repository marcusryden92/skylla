// Smoke test for src/worker.js against test/fake-claude.js, over both transports:
// turns, cost deltas, mode/model switches, permission prompts, interrupt, effort
// restart, kill, queued sends - and for the hosted transport, a dropped link and
// a reattach from a second process (what a skylla restart does).
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
process.env.SKYLLA_CLAUDE_CLI = join(here, 'fake-claude.js'); // read when worker.js loads
const { Worker } = await import(pathToFileURL(join(here, '..', 'src', 'worker.js')).href);

const dir = mkdtempSync(join(tmpdir(), 'skylla-worker-smoke-'));
const hostsDir = join(dir, 'hosts');
const readMeta = name => JSON.parse(readFileSync(join(hostsDir, `${name}.meta.json`), 'utf8'));

// Phase 1 of the reattach test, run as a child: start a hosted session, finish
// one turn, then exit without killing it - the host keeps claude alive.
if (process.argv[2] === 'leave-running') {
  const w = new Worker({ name: 'survivor', cwd: process.argv[3], hostsDir: join(process.argv[3], 'hosts') });
  w.on('result', () => process.stdout.write(JSON.stringify({ sessions: w.sessionIds, cost: w.cost }) + '\n', () => process.exit(0)));
  w.start('before restart');
  await new Promise(() => {});
}

let step = 'startup';
const fail = msg => { console.error(`worker-smoke: FAIL [${step}] ${msg}`); process.exit(1); };
setTimeout(() => fail('timeout'), 60_000).unref();

const until = (w, cond, what) => new Promise(res => {
  const t = setTimeout(() => fail(`never happened: ${what}\n  last lines: ${w.lines.slice(-6).join(' | ')}`), 10_000);
  const check = () => { if (!cond()) return; clearTimeout(t); w.off('update', check); w.off('exit', check); res(); };
  w.on('update', check); w.on('exit', check);
  check();
});
const next = (w, event) => new Promise(res => w.once(event, res));
const has = (w, text) => w.lines.some(l => l.includes(text));
const cents = w => Math.round(w.cost * 100);

async function exercise(label, opts) {
  const at = s => { step = `${label}: ${s}`; };
  const w = new Worker({ name: `smoke-${label}`, cwd: dir, hostsDir, ...opts });
  const shells = [];
  w.on('shell', e => shells.push(e));

  at('first turn');
  let done = next(w, 'result');
  w.start('hello');
  assert.equal(w.status, 'running');
  await done;
  assert.ok(w.live);
  assert.equal(w.status, 'idle');
  assert.ok(has(w, '> hello') && has(w, 'echo: hello'));
  assert.equal(w.model, 'fake-model');
  assert.equal(w.contextTokens, 1500);
  assert.equal(cents(w), 1);
  await until(w, () => has(w, 'fake stderr'), 'stderr line shown');

  at('second turn adds only the cost delta');
  done = next(w, 'result');
  w.send('again');
  await done;
  assert.equal(cents(w), 2);

  at('permission mode');
  assert.equal(w.effectiveMode, 'acceptEdits');
  w.setPermissionMode('bypassPermissions');
  await until(w, () => w.effectiveMode === 'bypassPermissions', 'mode accepted');
  w.setPermissionMode('auto');
  await until(w, () => has(w, 'mode auto refused: auto unavailable (staying in bypassPermissions)'), 'mode refused');
  w.setPermissionMode('acceptEdits');
  await until(w, () => w.effectiveMode === 'acceptEdits', 'mode back');

  at('model switch');
  w.setModel('other-model');
  await until(w, () => w.model === 'other-model' && has(w, 'now on other-model'), 'model switched');

  at('permission prompt');
  done = next(w, 'result');
  w.send('PERM please');
  await until(w, () => w.permRequests.length === 1, 'permission requested');
  assert.ok(has(w, 'PERMISSION NEEDED: [Bash] echo hi'));
  w.respondPermission(true);
  await done;
  assert.equal(w.permRequests.length, 0);
  assert.ok(has(w, 'allowed: [Bash]') && has(w, '[Bash] echo hi') && has(w, '⇠ hi · there'));
  assert.deepEqual(shells, [{ cmd: 'echo hi', out: 'hi\nthere' }]);

  at('interrupt');
  done = next(w, 'result');
  w.send('SLOW task');
  await until(w, () => has(w, 'working'), 'turn under way');
  assert.equal(w.status, 'running');
  w.interrupt();
  await done;
  assert.equal(w.status, 'idle');
  assert.equal(cents(w), 4);

  at('effort restart keeps the session');
  const gen = w.generation, sessions = [...w.sessionIds];
  w.setEffort('high');
  await until(w, () => has(w, 'now at effort high'), 'restarted for effort');
  assert.ok(w.live);
  assert.equal(w.generation, gen);
  assert.deepEqual(w.sessionIds, sessions);
  done = next(w, 'result');
  w.send('after effort');
  await done;
  assert.equal(cents(w), 5); // the new process counts from zero again

  if (opts.direct) {
    at('kill');
    const exit = next(w, 'exit');
    w.kill();
    await exit;
  } else {
    at('dropped link reconnects');
    const thief = net.connect(readMeta(w.name).pipe); // the host serves one client: newest wins
    await until(w, () => has(w, 'host link lost - reconnecting'), 'link loss noticed');
    done = next(w, 'result');
    w.send('through the gap'); // queued until the link is back
    await done;
    thief.destroy();
    assert.ok(has(w, 'echo: through the gap'));

    at('kill');
    const exit = next(w, 'exit');
    w.kill();
    await exit;
    await new Promise(r => setTimeout(r, 600)); // host removes its meta file on the way out
    assert.ok(!existsSync(join(hostsDir, `${w.name}.meta.json`)));
  }
  assert.ok(!w.live);
  assert.equal(w.status, 'killed');

  at('send while down is queued for the next launch');
  w.send('queued');
  assert.ok(!has(w, '> queued'));
  done = next(w, 'result');
  w.resume();
  await done;
  assert.ok(has(w, '--- resumed') && has(w, 'echo: queued'));
  const exit = next(w, 'exit');
  w.kill();
  await exit;
}

async function reattach() {
  step = 'reattach: first process leaves its session running';
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'leave-running', dir], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
  let outText = '';
  child.stdout.on('data', d => { outText += d; });
  await new Promise(res => child.on('close', res));
  const before = JSON.parse(outText);
  assert.equal(Math.round(before.cost * 100), 1);

  step = 'reattach: second process picks it up';
  const meta = readMeta('survivor');
  const w = new Worker({ name: 'survivor', cwd: dir, hostsDir });
  w.sessionIds = before.sessions;
  w.cost = before.cost;
  w.attach(meta);
  assert.ok(w.live);
  assert.equal(w.status, 'idle');
  assert.ok(has(w, 'reattached'));
  const done = next(w, 'result');
  w.send('after restart');
  await done;
  assert.ok(has(w, 'echo: after restart'));
  // the first total after a reattach is only a baseline (it includes spend already counted)
  assert.equal(cents(w), 1);
  const second = next(w, 'result');
  w.send('one more');
  await second;
  assert.equal(cents(w), 2);

  step = 'reattach: kill';
  const exit = next(w, 'exit');
  w.kill();
  await exit;
  assert.ok(!w.live);
}

await exercise('direct', { direct: true });
await exercise('hosted', {});
await reattach();
console.log('worker-smoke: ok');
process.exit(0);
