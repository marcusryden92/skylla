import { home, project, stop, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { meterUsage, quotaWindows } from '../src/providers/openai/usage.js';
import { quotaSummary } from '../src/web/quota.js';
import { readManifest } from '../src/manifest.js';
import { parseArgs } from '../src/util/args.js';
import { buildReport } from '../src/util/report.js';
import { snapshot } from '../src/util/snapshot.js';
import { ctx, initContext, prepareRunDir, restoreSpend, saveManifest, state, totalCost } from '../src/app/context.js';
import { killWorker, newWorker, wireWorker } from '../src/app/workers.js';
import { startMonitors } from '../src/app/monitors.js';

process.env.SKYLLA_CODEX_CLI = fileURLToPath(new URL('./fixtures/codex.js', import.meta.url));

function run(budget) {
  const cwd = project();
  initContext(parseArgs(['--direct'], cwd), {
    runId: 'test', runDir: join(cwd, '.skylla', 'runs', 'test'), budget, provider: 'openai',
  });
  prepareRunDir();
}

function session(name, model) {
  const w = newWorker({ name, model, cwd: project(), systemPrompt: 'test role', effort: 'high' });
  wireWorker(w);
  if (name === 'orch') state.orchestrator = w;
  else state.workers.push(w);
  return w;
}

test('quota labels distinguish window duration from refresh age', () => {
  const windows = quotaWindows({ rateLimits: {
    primary: { windowDurationMins: 300, usedPercent: 33 },
    secondary: { windowDurationMins: 10080, usedPercent: 12 },
  } });
  assert.equal(quotaSummary(windows), '5h 33% used · weekly 12% used');
  assert.equal(quotaSummary([{ minutes: 10008, percent: 5 }]), '6d 22h 48m 5% used');
  assert.equal(quotaSummary([{ minutes: null, percent: 0 }]), 'quota 0% used');
  assert.equal(quotaSummary([]), 'unavailable');
});

test('cumulative usage prices inclusive subsets once and checks thresholds and resets', () => {
  const total = { inputTokens: 300_000, cachedInputTokens: 150_000, cacheWriteInputTokens: 100_000,
    outputTokens: 5000, reasoningOutputTokens: 4000, totalTokens: 305_000 };
  const usage = { total, last: total, modelContextWindow: null };
  const update = meterUsage(null, usage, 'gpt-6.3-astra');
  assert.equal(update.costDelta, 5.22);
  assert.equal(update.contextLimit, null);
  assert.equal(meterUsage(update.total, usage, 'gpt-6-luna').costDelta, 0);
  assert.equal(meterUsage(null, usage, 'another-model').costDelta, null);
  assert.match(meterUsage(update.total, { total: { ...total, outputTokens: 4000, totalTokens: 304_000 } }, 'gpt-6-luna').error, /inconsistent/);
  assert.match(meterUsage(null, { total: { ...total, cachedInputTokens: 310_000 } }, 'gpt-6-luna').error, /invalid/);
});

test('serialized turns enforce global caps and preserve priced generations through replacement and retirement', async t => {
  run(0.05);
  const o = session('orch', 'gpt-6.3-astra');
  t.after(() => stop(o));
  const weeklyBefore = state.weekUsd;
  o.start('metered first');
  o.send('metered blocked');
  await until(() => o.lines.some(l => l.includes('cap reached')), 'global cap');
  assert.equal(o.cost, 0.0552);
  assert.equal(o.contextPct, 25);
  assert.doesNotMatch(readFileSync(join(o.cwd, 'wire.jsonl'), 'utf8'), /metered blocked/);
  await stop(o);

  const saved = readManifest(state.runDir);
  const previous = session('orch', 'gpt-6-luna');
  t.after(() => stop(previous));
  restoreSpend(previous, saved.orchestrator);
  previous.generation = saved.orchestrator.generation;
  previous.sessionIds = saved.orchestrator.sessions;
  ctx.weeklyCounted = totalCost();
  state.budget = Infinity;
  const next = new Promise(resolve => previous.once('result', resolve));
  previous.start('metered after restart');
  await next;
  assert.equal(previous.generation, 2);
  assert.equal(totalCost(), 0.0552 + 0.0006925);
  assert.ok(Math.abs(state.weekUsd - weeklyBefore - totalCost()) < 1e-10);

  const w = session('worker', 'gpt-6.3-astra');
  t.after(() => stop(w));
  state.budget = 1;
  const completed = new Promise(resolve => w.once('result', resolve));
  w.start('metered worker');
  await completed;
  killWorker(w);
  await until(() => state.retired.length === 1, 'worker retirement');
  assert.equal(snapshot(state).totalCost, 0.0552 * 2 + 0.0006925);
  assert.match(buildReport({ runId: 'test', state }), /\$0\.11 API estimate/);
  assert.equal(readManifest(state.runDir).workers[0].usageCheckpoint.turnId, 'turn-1');
  const weekly = state.weekUsd;
  saveManifest();
  assert.equal(state.weekUsd, weekly);
});

test('a worker that exceeds half the run cap cannot dispatch another turn', async t => {
  run(0.10);
  session('orch', 'gpt-6.3-astra');
  const w = session('worker', 'gpt-6.3-astra');
  t.after(() => stop(w));
  w.start('metered first');
  w.send('worker cap blocked');
  await until(() => w.lines.some(l => l.includes('Worker Codex estimate cap reached')), 'per-worker cap');
  assert.ok(totalCost() < state.budget);
  assert.doesNotMatch(readFileSync(join(w.cwd, 'wire.jsonl'), 'utf8'), /worker cap blocked/);
});

test('missing usage blocks queued turns until the budget is explicitly unlimited', async t => {
  run(10);
  const o = session('orch', 'gpt-6.3-astra');
  t.after(() => stop(o));
  o.start('metered first');
  o.send('missing token update');
  o.send('must not dispatch');
  await until(() => o.lines.some(l => l.includes('usage is incomplete')), 'metering gate');
  assert.equal(o.cost, 0.0552);
  assert.match(snapshot(state).spendLabel, /≥\$0\.06 API estimate/);
  assert.equal(state.weekIncomplete, true);
  assert.doesNotMatch(readFileSync(join(o.cwd, 'wire.jsonl'), 'utf8'), /must not dispatch/);
  state.budget = Infinity;
  const completed = new Promise(resolve => o.once('result', resolve));
  o.send('metered explicitly unlimited');
  await completed;
  assert.equal(o.cost, 0.1104);
  assert.match(readManifest(state.runDir).orchestrator.meteringGap, /without new token counts/);
});

test('unpriced defaults require unlimited before startup and quota monitor sanitizes results', async t => {
  run(10);
  const o = session('orch', 'auto');
  t.after(() => stop(o));
  o.start('never sent');
  await until(() => !o.active, 'unsupported rate');
  assert.match(o.lines.join(' '), /rates are unavailable/);
  assert.doesNotMatch(readFileSync(join(o.cwd, 'wire.jsonl'), 'utf8'), /thread\/start|never sent/);
  state.budget = Infinity;
  const ready = new Promise(resolve => o.once('ready', resolve));
  o.start();
  await ready;
  startMonitors();
  await until(() => state.planUsage?.windows.length, 'quota refresh');
  assert.deepEqual(snapshot(state).planUsage.windows, [{ percent: 33, minutes: 300, resetsAt: 123000 }]);
  assert.doesNotMatch(JSON.stringify(snapshot(state)), /PRIVATE_VALUE/);
  const requests = readFileSync(join(o.cwd, 'wire.jsonl'), 'utf8').match(/account\/rateLimits\/read/g);
  assert.equal(requests.length, 1);
  state.launcher = true;
  startMonitors();
  assert.equal(state.planUsage, null);
  assert.equal(snapshot(state).orchestrator.contextPct, null);
  assert.match(readFileSync(join(home, '.skylla-usage.json'), 'utf8'), /"incomplete":true/);
});
