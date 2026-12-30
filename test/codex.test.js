import { project, until, stop } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from '../src/worker.js';
import { getProvider, registerProvider } from '../src/providers/index.js';
import { openai, CodexSession } from '../src/providers/openai/session.js';
import { resolveCodexCommand } from '../src/providers/openai/command.js';
import { snapshot } from '../src/util/snapshot.js';

const cli = fileURLToPath(new URL('./fixtures/codex.js', import.meta.url));
process.env.SKYLLA_CODEX_CLI = cli;
assert.throws(() => getProvider('openai'), /Unknown provider/); // private until launch is supported
registerProvider(openai);
const options = () => ({ provider: 'openai', name: 'agent', cwd: project(), model: 'auto', effort: 'high', systemPrompt: 'test role' });

test('resolves a launcher with spaces without a shell and respects explicit overrides', () => {
  const path = join(project(), 'fake codex.js');
  copyFileSync(cli, path);
  assert.deepEqual(resolveCodexCommand({ SKYLLA_CODEX_CLI: path }), { bin: process.execPath, args: [path] });
  assert.equal(resolveCodexCommand({ SKYLLA_CODEX_CLI: path + '.missing' }), null);
  assert.equal(resolveCodexCommand({ PATH: '' }), null);
});

test('missing CLI releases the worker without falling back to Claude', async t => {
  const opts = options();
  process.env.SKYLLA_CODEX_CLI = join(opts.cwd, 'not-installed.exe');
  t.after(() => { process.env.SKYLLA_CODEX_CLI = cli; });
  const w = new Worker(opts);
  w.start('never sent');
  await until(() => !w.active, 'missing CLI error');
  assert.equal(w.status, 'error');
  assert.match(w.lines.join(' '), /Install Codex CLI/);
  assert.deepEqual(w.sessionIds, []);
});

test('cancelling while Codex initializes leaves no session or active child', async () => {
  const w = new Worker(options());
  w.start('cancelled prompt');
  const session = w.session;
  w.interrupt();
  await until(() => !session.pid && !w.active, 'initialization cancellation');
  assert.equal(w.status, 'killed');
  assert.deepEqual(w.sessionIds, []);
  assert.deepEqual(w.pendingSends, []);
});

test('ChatGPT handshake, serialized turns, tools and final message isolation', async t => {
  const opts = options();
  const w = new Worker(opts);
  const readyModels = [];
  w.on('ready', () => readyModels.push(w.model));
  t.after(() => stop(w));
  const replies = [], results = [], shells = [], progress = [];
  w.on('text', text => replies.push(text));
  w.on('result', event => results.push(event.status));
  w.on('shell', event => shells.push(event));
  w.on('update', () => {
    if (w.progress) progress.push(snapshot({ workers: [w] }).workers[0].lines.at(-1));
  });
  w.start('tools');
  w.send('next');
  await until(() => results.length === 2, 'two Codex turns');
  assert.equal(w.active, true);
  assert.deepEqual(w.sessionIds, ['thread-123']);
  assert.equal(w.model, 'Model-A');
  assert.deepEqual(readyModels, ['Model-A']);
  assert.equal(w.effectiveMode, 'acceptEdits');
  assert.deepEqual(w.session.models[0].efforts, ['high']);
  assert.ok(progress.includes('å🌲'));
  assert.equal(w.lines.filter(l => l === 'reply tools').length, 1);
  assert.ok(w.lines.includes('[File declined] example.md'));
  assert.deepEqual(shells, [{ cmd: 'test', out: 'output' }]);
  w.send('hold');
  await until(() => w.session.turn?.id === 'turn-3', 'interruptible turn');
  w.interrupt();
  await until(() => results.length === 3, 'interrupted result');
  w.send('unknown');
  w.send('fail');
  w.send('again');
  await until(() => results.length === 6, 'continued conversation');
  assert.deepEqual(results, ['completed', 'completed', 'interrupted', 'completed', 'failed', 'completed']);
  assert.deepEqual(replies, ['reply tools', 'reply next', 'reply again']);
  assert.equal(w.status, 'idle');
  w.contextTokens = 1200;
  w.compact();
  await until(() => results.length === 7, 'native Codex compaction');
  assert.equal(w.contextTokens, 0);
  assert.deepEqual(w.sessionIds, ['thread-123']);
  assert.equal(replies.length, 3);
  assert.doesNotMatch(w.lines.join('\n'), /PRIVATE_VALUE/);
  const wire = readFileSync(join(w.cwd, 'wire.jsonl'), 'utf8');
  assert.match(wire, /"decision":"decline"/);
  assert.match(wire, /thread\/compact\/start/);
});

for (const [scenario, expected] of [
  ['timeout', /timed out/], ['invalid', /Malformed/], ['exit', /exited/],
  ['wrong', /codex login/], ['incompatible', /Incompatible/], ['unsafe', /permission policy/],
  ['shell_tool', /could not confirm/], ['multi_agent', /could not confirm/],
  ['native', /permission policy/],
  ['managed', /Managed permissions/],
  ['unavailable', /model unavailable/],
]) {
  test('Codex rejects ' + scenario + ' without sending a task', async t => {
    process.env.SKYLLA_TEST_CODEX = scenario;
    t.after(() => { delete process.env.SKYLLA_TEST_CODEX; });
    const opts = options();
    if (scenario === 'unavailable') opts.model = 'missing';
    const session = new CodexSession({ ...opts, timeout: scenario === 'timeout' ? 1000 : 5000 });
    t.after(() => session.kill());
    const errors = [];
    session.on('failure', err => errors.push(err.message));
    await session.open({}).catch(err => errors.push(err.message));
    session.kill();
    await until(() => !session.pid, 'Codex process exit');
    assert.match(errors.join(' '), expected);
    assert.doesNotMatch(errors.join(' '), /PRIVATE_VALUE/);
    assert.doesNotMatch(readFileSync(join(opts.cwd, 'wire.jsonl'), 'utf8'), /turn\/start/);
  });
}
