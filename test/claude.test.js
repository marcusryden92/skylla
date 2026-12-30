import { project, until, received, stop } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { ClaudeSession } from '../src/providers/claude/session.js';
import { Worker } from '../src/worker.js';
import { parseDirectives } from '../src/orchestrator.js';
import { transcriptFile } from '../src/util/transcript.js';
import { parseArgs } from '../src/util/args.js';
import { listRuns } from '../src/runs.js';
import { initContext, prepareRunDir, state, saveManifest, totalCost } from '../src/app/context.js';
import { resumeRun } from '../src/app/launch.js';
import { handleUserInput } from '../src/app/commands.js';

test('stream framing preserves UTF-8, directive boundaries, shell events and usage', () => {
  const decoder = new ClaudeSession({ cwd: project() });
  const events = [], lines = [];
  let tokens, total = 0;
  decoder.on('line', line => lines.push(line));
  decoder.on('text', text => events.push(...parseDirectives(text)));
  decoder.on('shell', event => events.push(event));
  decoder.on('context', value => { tokens = value; });
  decoder.on('usage', ({ costDelta }) => { total += costDelta; });
  decoder.on('result', () => events.push(total));
  const bytes = Buffer.from([
    { type: 'assistant', message: {
      usage: { input_tokens: 3, cache_read_input_tokens: 5, cache_creation_input_tokens: 8 },
      content: [
        { type: 'text', text: 'Snö 🌲\n@@PLAN {"summary":"check"}\n@@SPAWN {broken}' },
        { type: 'tool_use', id: 'call', name: 'Bash', input: { command: 'echo hi' } },
      ],
    } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: [{ text: 'hi' }] }] } },
    { type: 'result', total_cost_usd: 0.2 },
    { type: 'result', total_cost_usd: 0.35 },
  ].map(x => JSON.stringify(x) + '\n').join(''));
  const split = bytes.indexOf('🌲') + 1;
  decoder.onData(bytes.subarray(0, split));
  decoder.onData(bytes.subarray(split, split + 8));
  assert.deepEqual(events, []);
  decoder.onData(bytes.subarray(split + 8));
  assert.deepEqual(events, [
    { kind: 'PLAN', summary: 'check' }, { kind: 'PARSE_ERROR', raw: '@@SPAWN {broken}' },
    { cmd: 'echo hi', out: 'hi' }, 0.2, 0.35,
  ]);
  assert.equal(tokens, 16);
  assert.deepEqual(lines, ['Snö 🌲', '@@PLAN {"summary":"check"}', '@@SPAWN {broken}', '[Bash] echo hi', '⇠ hi']);
});

for (const direct of [true, false]) {
  test((direct ? 'direct' : 'hosted') + ' Claude turns, controls, reattach and retirement', async t => {
    const cwd = project();
    const opts = { name: 'worker', model: 'sonnet', cwd, hostsDir: cwd, direct, systemPrompt: 'line 1\nline 2' };
    let w = new Worker(opts);
    t.after(() => stop(w));
    const events = [];
    for (const event of ['text', 'result', 'exit']) w.on(event, () => events.push(event));
    w.start('controls');
    await until(() => w.status === 'idle', 'first result');
    assert.equal(w.cost, 0.2);
    assert.deepEqual(w.permRequests.map(p => p.id), ['cmd', 'ask']);
    w.respondPermission(false);
    w.respondPermission(true);
    assert.equal(w.permRequests.length, 1, 'a question needs an answer');
    assert.ok(w.answerAll('blue'));
    w.setModel('opus');
    w.setPermissionMode('manual');
    w.interrupt();
    w.send('second');
    await until(() => w.status === 'idle', 'second result');
    assert.equal(w.cost, 0.35);
    assert.equal(w.model, 'opus');
    assert.equal(w.effectiveMode, 'manual');
    const [launch, , deny, answer, model, mode, interrupt] = received(w);
    assert.ok(launch.args.includes(opts.systemPrompt));
    assert.equal(deny.response.request_id, 'cmd');
    assert.equal(deny.response.response.behavior, 'deny');
    assert.equal(answer.response.request_id, 'ask');
    assert.deepEqual(answer.response.response.updatedInput.answers, { 'Color?': 'blue' });
    assert.deepEqual([model, mode, interrupt].map(m => m.request.subtype), ['set_model', 'set_permission_mode', 'interrupt']);
    assert.deepEqual(events, ['text', 'result', 'text', 'result']);

    if (!direct) {
      const metaPath = join(cwd, 'worker.meta.json');
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
      const old = w;
      // Simulate the dashboard exiting without killing the detached host.
      old.session.transport.detach();
      w = new Worker(opts);
      w.sessionIds = [...old.sessionIds];
      w.cost = old.cost;
      w.attach(meta);
      w.send('baseline');
      await until(() => w.status === 'idle', 'reattached result');
      assert.equal(w.cost, 0.35);
      w.send('following');
      await until(() => w.status === 'idle', 'reattached delta');
      assert.equal(w.cost, 0.5);
      await stop(w);
      await until(() => !existsSync(metaPath), 'host cleanup');
    } else {
      await stop(w);
      assert.equal(events.at(-1), 'exit');
    }
    w.send('queued');
    w.start('fresh');
    await until(() => w.lines.includes('reply queued'), 'queued input');
    assert.deepEqual(received(w).filter(x => x.type === 'user').map(x => x.message.content[0].text), ['fresh', 'queued']);
    await stop(w);
    if (!direct) await until(() => !existsSync(join(cwd, 'worker.meta.json')), 'recycled host cleanup');
  });
}

test('legacy run restores history and accounting, gates spawns and recycles workers', async t => {
  const cwd = project();
  const runs = join(cwd, '.skylla', 'runs');
  const runId = 'legacy';
  const runDir = join(runs, runId);
  initContext(parseArgs(['--direct'], cwd), { runId, runDir, budget: 10, startIdle: false });
  prepareRunDir();
  t.after(async () => {
    await Promise.all([state.orchestrator, ...state.workers].map(stop));
  });
  const model = 'claude-sonnet-5-5';
  const manifest = {
    cwd, runId, budget: 10, totalCost: 1.75,
    orchestrator: { model, sessions: ['orch-id'], cost: 1 },
    workers: [
      { name: 'review', model, cwd, sessions: ['prior', 'current'], generation: 2, cost: 0.5, effort: 'high' },
      { name: 'retired', model, sessions: ['gone'], cost: 0.25, retired: true },
    ],
  };
  const file = join(runDir, 'manifest.json');
  writeFileSync(file, JSON.stringify(manifest));
  const transcript = transcriptFile(cwd, 'orch-id');
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: 'Original request' } }));
  writeFileSync(transcriptFile(cwd, 'current'), JSON.stringify({
    type: 'assistant', message: { usage: { input_tokens: 123 }, content: [{ type: 'text', text: 'Previous work' }] },
  }));
  assert.equal(listRuns(runs)[0].title, 'Original request');
  resumeRun(manifest);
  const [worker] = state.workers;
  const orch = state.orchestrator;
  assert.equal(state.workers.length, 1);
  assert.equal(totalCost(), 1.75);
  assert.equal(worker.effort, 'high');
  assert.equal(worker.contextTokens, 123);
  assert.ok(worker.lines.includes('Previous work'));
  assert.equal(state.planApproved, true, 'legacy resume assumes approval');
  await until(() => orch.status === 'idle', 'orchestrator resync');
  handleUserInput('@curr follow up');
  await until(() => worker.lines.includes('reply follow up'), 'session prefix routing');
  assert.deepEqual(worker.sessionIds, ['prior', 'current']);
  assert.ok(received(worker)[0].args.includes('--resume'));
  const spawn = '@@SPAWN {"name":"next","model":"sonnet","prompt":"read"}';
  orch.emit('text', '@@PLAN {"summary":"first"}\n' + spawn);
  assert.equal(state.workers.length, 1);
  handleUserInput('/approve');
  state.maxWorkers = 1;
  orch.emit('text', spawn);
  assert.equal(state.workers.length, 1);
  state.maxWorkers = 2;
  orch.emit('text', spawn);
  assert.equal(state.workers.length, 2);
  orch.emit('text', '@@PLAN {"summary":"changed"}');
  assert.equal(state.planApproved, false);
  worker.emit('text', '===HANDOFF_REQUEST===');
  assert.ok(worker.handoffFile);
  writeFileSync(worker.handoffFile, 'Continue the review');
  worker.emit('text', '===HANDOFF_DONE===');
  await until(() => worker.generation === 3 && worker.status === 'idle', 'handoff generation');
  assert.equal(worker.sessionIds.length, 3);
  assert.match(received(worker)[1].message.content[0].text, /review-gen2\.md/);
  saveManifest();
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.totalCost, totalCost());
  assert.equal(saved.workers.find(w => w.retired).cost, 0.25);
});
