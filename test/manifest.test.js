import { home, project, stop, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readManifest, normalizeManifest, writeManifest } from '../src/manifest.js';
import { initContext, state, saveManifest } from '../src/app/context.js';
import { startFromLauncher } from '../src/app/launch.js';
import { handleUserInput } from '../src/app/commands.js';
import { registerProvider } from '../src/providers/index.js';
import { listRuns } from '../src/runs.js';
import { parseArgs } from '../src/util/args.js';
import { transcriptFile } from '../src/util/transcript.js';
import { snapshot } from '../src/util/snapshot.js';

registerProvider({ id: 'synthetic', createSession() { throw new Error('unexpected provider start'); } });

function put(cwd, id, data) {
  const file = join(cwd, '.skylla', 'runs', id, 'manifest.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data));
  return file;
}

const orch = { model: 'claude-sonnet-5-5', sessions: ['saved'], cost: 2 };

test('provider-scoped history, run ordering and inherited session ownership', () => {
  const cwd = project();
  const file = transcriptFile(cwd, 'saved');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ type: 'user', message: { content: 'Claude history' } }));
  const legacy = put(cwd, 'legacy', { cwd, orchestrator: orch, workers: [] });
  const before = readFileSync(legacy, 'utf8');
  utimesSync(legacy, 100, 100);
  const second = put(cwd, 'other', {
    cwd, schemaVersion: 1, provider: 'synthetic', budget: 'unlimited',
    orchestrator: { model: 'Case-1', sessions: ['saved'] },
    workers: [{ name: 'gone', model: 'Case-2', sessions: ['older', 'newer'], retired: true, cost: 2 }],
  });
  const list = listRuns(join(cwd, '.skylla', 'runs'));
  assert.deepEqual(list.map(r => [r.id, r.provider, r.title]), [
    ['other', 'synthetic', '(no messages)'], ['legacy', 'claude', 'Claude history'],
  ]);
  assert.equal(readFileSync(legacy, 'utf8'), before);
  const m = readManifest(dirname(second));
  assert.equal(m.workers[0].provider, 'synthetic');
  assert.equal(m.orchestrator.provider, 'synthetic');
  assert.equal(m.planApproved, false);
  writeManifest({
    ...m, runDir: dirname(second), budget: Infinity, workers: [], retired: m.workers,
    orchestrator: { ...m.orchestrator, sessionIds: m.orchestrator.sessions },
  }, 'other', 2);
  const saved = readManifest(dirname(second));
  assert.equal(saved.budget, 'unlimited');
  assert.deepEqual(saved.workers, m.workers);
  assert.equal(saved.orchestrator.model, 'Case-1');
});

test('bad ownership and interrupted startup leave the current run intact', () => {
  const dir = project();
  const good = { schemaVersion: 1, provider: 'claude', orchestrator: orch, workers: [] };
  const current = { active: true };
  state.orchestrator = current;
  for (const change of [
    { provider: 'missing' }, { schemaVersion: 2 }, { provider: null }, { workers: [null] },
    { orchestrator: { ...orch, provider: 'synthetic' } },
    { orchestrator: { ...orch, sessions: 'bad' } }, { orchestrator: { ...orch, opening: true } },
  ]) {
    const file = put(dir, 'bad', { ...good, ...change });
    const before = readFileSync(file, 'utf8');
    assert.equal(startFromLauncher({ action: 'resume', dir, runId: 'bad' }).ok, false);
    assert.equal(state.orchestrator, current);
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  assert.throws(() => normalizeManifest({ ...good, workers: [{ name: 'w', sessions: [], provider: 'synthetic' }] }));
});

test('restart preserves the plan gate and never counts saved costs twice', async t => {
  const dir = project();
  initContext(parseArgs(['--direct'], dir), { startIdle: true, budget: 10 });
  t.after(() => stop(state.orchestrator));
  const file = put(dir, 'run', {
    schemaVersion: 1, provider: 'claude', cwd: dir, orchestrator: orch, workers: [],
    pendingPlan: { summary: 'original', workers: [] }, planApproved: false,
  });
  const restart = () => startFromLauncher({ action: 'resume', dir, runId: 'run' });
  assert.equal(restart().ok, true);
  await until(() => state.orchestrator.status === 'idle', 'resync');
  assert.equal(state.planApproved, false);
  assert.equal(snapshot(state).orchestrator.provider, 'claude');
  assert.equal(state.pendingPlan.summary, 'original');
  saveManifest();
  assert.ok(Math.abs(JSON.parse(readFileSync(join(home, '.skylla-usage.json'))).usd - 0.2) < 1e-8);
  state.orchestrator.emit('text', '@@SPAWN {"name":"blocked","model":"sonnet","prompt":"no"}');
  assert.equal(state.workers.length, 0);
  handleUserInput('/approve');
  assert.equal(readManifest(dirname(file)).planApproved, true);
  await stop(state.orchestrator);
  assert.equal(restart().ok, true);
  assert.equal(state.planApproved, true);
  state.orchestrator.emit('text', '@@PLAN {"summary":"replacement"}');
  const changed = readManifest(dirname(file));
  assert.equal(changed.planApproved, false);
  assert.equal(changed.pendingPlan.summary, 'replacement');
  handleUserInput('/reject');
  assert.equal(readManifest(dirname(file)).pendingPlan, null);
});
