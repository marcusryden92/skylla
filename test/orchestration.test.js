import { project, stop, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { initContext, state } from '../src/app/context.js';
import { closeCodexRun, startFromLauncher } from '../src/app/launch.js';
import { handleUserInput as input } from '../src/app/commands.js';
import { parseArgs } from '../src/util/args.js';
import { readManifest } from '../src/manifest.js';

const cli = fileURLToPath(new URL('../src/index.js', import.meta.url));
process.env.SKYLLA_CODEX_CLI = fileURLToPath(new URL('./fixtures/codex.js', import.meta.url));
process.env.SKYLLA_TEST_CODEX = 'orchestration';
process.env.SKYLLA_TEST_ORCHESTRATION = '1';

function repo() {
  const cwd = project();
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init');
  writeFileSync(join(cwd, 'example.txt'), 'fixture');
  git('add', 'example.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  return cwd;
}

for (const provider of ['claude', 'openai']) {
  test(`${provider} follows plan approval, a visible worktree assignment and one final report`, async t => {
    const cwd = repo();
    initContext(parseArgs(['--direct'], cwd), { budget: 10, startIdle: true });
    t.after(async () => {
      if (state.provider === 'openai') await closeCodexRun({ cancel: true });
      else await Promise.all([state.orchestrator, ...state.workers].map(stop));
    });
    const opened = await startFromLauncher({ dir: cwd, provider, task: 'run fixture', budget: 10 });
    assert.equal(opened.ok, true, opened.text);
    await until(() => state.pendingPlan?.summary === 'Review the fixture', 'initial plan');
    input('replace the plan');
    await until(() => state.pendingPlan?.summary === 'Review revised fixture', 'changed plan');
    assert.equal(state.planApproved, false);
    assert.equal(state.workers.length, 0);
    assert.equal(existsSync(join(cwd, '.skylla', 'trees', 'review')), false);
    input('/approve');
    await until(() => state.workers[0]?.lines.some(l => l.includes('Ready for follow-up.')), 'assigned worker');
    const w = state.workers[0];
    assert.equal(w.provider, provider);
    assert.equal(w.cwd, join(cwd, '.skylla', 'trees', 'review'));
    assert.equal(state.workers.length, 1);
    input('@review worker follow-up');
    await until(() => state.done, 'report written');
    assert.equal(state.workers.length, 0);
    assert.equal(state.retired[0].name, 'review');
    const report = readFileSync(join(state.runDir, 'report.md'), 'utf8');
    assert.match(report, /Fixture reviewed/);
    assert.doesNotMatch(report, /Duplicate report/);
    assert.equal(readManifest(state.runDir).workers[0].retired, true);
    const args = [cli, '-C', cwd];
    assert.match(execFileSync(process.execPath, [...args, 'runs'], { encoding: 'utf8' }), new RegExp(provider));
    const wrong = provider === 'claude' ? 'openai' : 'claude';
    for (const id of [[], [state.runDir.split(/[\\/]/).at(-1)]]) {
      const resumed = spawnSync(process.execPath, [...args, '--provider', wrong, '--tui', 'resume', ...id], { encoding: 'utf8' });
      assert.match(resumed.stderr, new RegExp('belongs to ' + provider));
    }
  });
}

test('Codex compacts, clears and hands off through a bounded file on either role', async t => {
  const cwd = repo();
  initContext(parseArgs(['--direct'], cwd), { budget: Infinity, startIdle: true });
  t.after(() => closeCodexRun({ cancel: true }));
  const opened = await startFromLauncher({ dir: cwd, provider: 'openai', task: 'run fixture', budget: Infinity });
  assert.equal(opened.ok, true, opened.text);
  await until(() => state.pendingPlan, 'plan');
  input('/approve');
  await until(() => state.workers[0]?.status === 'idle', 'worker idle');
  const w = state.workers[0];
  for (const [prefix, target] of [['@review ', w], ['', state.orchestrator]]) {
    input(prefix + 'cancel fixture handoff please');
    await until(() => target.status === 'idle', 'natural language request acknowledged');
    const compact = new Promise(resolve => target.once('result', resolve));
    input(prefix + '/compact');
    assert.equal((await compact).compact, true);
    const before = target.generation;
    input(prefix + '/model gpt-6.2-sol');
    assert.equal(target.generation, before);
    const model = target.model === 'gpt-6-luna' ? 'gpt-6.3-astra' : 'gpt-6-luna';
    input(prefix + '/handoff ' + model);
    await until(() => target.generation === before + 1 && target.status === 'idle', 'new handoff generation');
    assert.equal(target.model, model);
    assert.ok(target.lines.some(l => l.includes('Continue the fixture review')));
    const spent = target.cost;
    input(prefix + '/clear');
    await until(() => target.generation === before + 2 && target.ready, 'cleared generation');
    assert.equal(target.cost, spent);
    assert.equal(target.status, 'idle');
  }
});

test('Codex rejects missing or cancelled handoff summaries and cross-provider directives', async t => {
  const cwd = project();
  initContext(parseArgs(['--direct'], cwd), { budget: Infinity, startIdle: true });
  t.after(() => closeCodexRun({ cancel: true }));
  const opened = await startFromLauncher({ dir: cwd, provider: 'openai', budget: Infinity });
  assert.equal(opened.ok, true, opened.text);
  const o = state.orchestrator;
  await until(() => o.ready, 'ready');
  o.emit('text', '@@PLAN {"summary":"test"}');
  state.planApproved = true;
  o.emit('text', '@@SPAWN {"provider":"claude","name":"wrong","model":"sonnet","prompt":"no"}');
  assert.equal(state.workers.length, 0);
  o.emit('text', '@@HANDOFF {"reason":"missing fixture"}');
  await until(() => o.lines.some(l => l.includes('requires a saved summary')), 'rejected marker');
  o.emit('text', '@@HANDOFF {"reason":"cancel fixture"}');
  await until(() => o.session.turn?.id && o.session.turn?.handoff, 'pending handoff');
  input('/stop');
  await until(() => o.status === 'idle', 'cancelled handoff');
  assert.equal(o.generation, 1);
  assert.equal(o.handoffFile, null);
});

test('CLI validates provider and model before creating a Codex run', () => {
  const cwd = project();
  const run = (...args) => spawnSync(process.execPath, [cli, '-C', cwd, ...args], { encoding: 'utf8', timeout: 8000 });
  assert.match(run('--provider', 'wrong').stderr, /Use --provider/);
  assert.match(run('--provider', 'openai', '--orch-model', 'unknown', '--tui', 'task').stderr, /model.*unavailable/);
  assert.match(run('--provider', 'openai', '--orch-model', 'Model-A', '--tui', 'task').stderr, /rates are unavailable/);
  assert.match(run('--provider', 'openai', '--mode', 'bypass', '--tui', 'task').stderr, /supports ask and manual/);
  assert.equal(existsSync(join(cwd, '.skylla', 'runs')), false);
});
