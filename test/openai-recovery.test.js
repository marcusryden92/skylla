import { project, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { claimCodexRun } from '../src/providers/openai/owner.js';
import { registerProvider } from '../src/providers/index.js';
import { openai } from '../src/providers/openai/session.js';
import { ctx, initContext, prepareRunDir, state } from '../src/app/context.js';
import { closeCodexRun, startFromLauncher } from '../src/app/launch.js';
import { newWorker, wireWorker } from '../src/app/workers.js';
import { handlers } from '../src/app/dashboard-handlers.js';
import { buildProcReport } from '../src/util/procs.js';
import { parseArgs } from '../src/util/args.js';
import { readManifest } from '../src/manifest.js';

process.env.SKYLLA_CODEX_CLI = fileURLToPath(new URL('./fixtures/codex.js', import.meta.url));
process.env.SKYLLA_TEST_CODEX = 'recovery';
registerProvider(openai);

function requestCount(cwd) {
  return readFileSync(join(cwd, 'wire.jsonl'), 'utf8').trim().split('\n')
    .map(JSON.parse).filter(message => message.method === 'turn/start');
}

async function setup() {
  const cwd = project();
  const runDir = join(cwd, '.skylla', 'runs', 'saved');
  initContext(parseArgs(['--direct'], cwd), { runDir, runId: 'saved', budget: Infinity, provider: 'openai' });
  prepareRunDir();
  ctx.codexLease = await claimCodexRun(runDir);
  const orch = newWorker({ name: 'orch', cwd, model: 'gpt-6.3-astra', effort: 'high' });
  state.orchestrator = orch;
  wireWorker(orch);
  return { cwd, runDir, orch, reopen: () => startFromLauncher({ dir: cwd, action: 'resume', runId: 'saved' }) };
}

test('cold recovery restores display history and delays context until the next explicit input', async t => {
  const { cwd, runDir, orch, reopen } = await setup();
  t.after(() => closeCodexRun({ cancel: true }));
  const completed = new Promise(resolve => orch.once('result', resolve));
  orch.start('metered @@SPAWN {}');
  await completed;
  assert.equal(orch.cost, 0.0552);
  await assert.rejects(claimCodexRun(runDir), /Close the other window/);
  await closeCodexRun();
  assert.equal((await reopen()).ok, true);
  const recovered = state.orchestrator;
  await until(() => recovered.ready, 'cold orchestrator');
  assert.equal(recovered.generation, 2);
  assert.equal(recovered.cost, orch.cost);
  assert.equal(state.workers.length, 0);
  assert.equal(requestCount(cwd).length, 1);
  assert.match(handlers.onTranscript('orch').text, /@@SPAWN/);

  const next = new Promise(resolve => recovered.once('result', resolve));
  recovered.send('continue');
  await next;
  assert.match(requestCount(cwd)[1].params.input[0].text, /historical context/);
  assert.match(handlers.onTranscript('orch').text, /### user\n\ncontinue/);
  recovered.clear();
  await until(() => recovered.ready && recovered.generation === 3, 'clear boundary');
  assert.equal(handlers.onTranscript('orch').text, '');
  await closeCodexRun();
  assert.equal((await reopen()).ok, true);
  await until(() => state.orchestrator.ready, 'cleared cold thread');
  assert.equal(state.orchestrator.cleared, true);
  assert.doesNotMatch(state.orchestrator.lines.join('\n'), /@@SPAWN/);
  assert.equal(requestCount(cwd).length, 2);
});

for (const prompt of ['hold', 'approval', 'broken wire', 'lost child']) {
  test(`cold recovery discards pending input and approvals after ${prompt}`, async t => {
    const { cwd, runDir, orch, reopen } = await setup();
    t.after(() => closeCodexRun({ cancel: true }));
    orch.start(prompt);
    if (prompt === 'approval') await until(() => orch.permRequests.length === 1, 'approval card');
    else if (prompt === 'hold' || prompt === 'lost child') {
      await until(() => orch.session?.turn?.id, 'active turn');
      if (prompt === 'lost child') {
        process.kill(orch.pid);
        await until(() => !orch.active, 'closed child');
      }
    }
    else await until(() => !orch.active, 'closed failed connection');
    const stale = orch.permRequests[0]?.id;
    if (orch.active) await assert.rejects(closeCodexRun(), /still working/);
    await closeCodexRun({ cancel: true });
    assert.equal((await reopen()).ok, true);
    await until(() => state.orchestrator.ready, 'cold thread');
    assert.equal(requestCount(cwd).length, 1);
    assert.equal(state.orchestrator.permRequests.length, 0);
    assert.equal(state.orchestrator.respondPermission(true, {}, stale), false);
    assert.ok(readManifest(runDir).orchestrator.meteringGap);
    assert.doesNotMatch(handlers.onTranscript('orch').text, /approval|broken wire|hold|lost child/);
  });
}

test('a remaining child marker prevents recovery, and only owned Codex children are listed', async () => {
  const runDir = project();
  const lease = await claimCodexRun(runDir);
  await new Promise(resolve => lease.close(resolve));
  writeFileSync(join(runDir, 'recovery', 'children', process.pid + '.pid'), String(process.pid));
  await assert.rejects(claimCodexRun(runDir), /Prior Codex child PID/);
  const { report, killable } = buildProcReport({
    procs: [
      { ProcessId: 55, Name: 'codex.exe', CommandLine: 'codex.exe app-server' },
      { ProcessId: 56, Name: 'codex.exe', CommandLine: 'codex.exe app-server' },
    ],
    scanOk: true, instances: [], self: { pid: 7 },
    attachedHostPids: new Set(), attachedNames: new Set(), directPids: new Set(),
    codexChildren: [{ pid: 55, name: 'worker' }],
  });
  assert.deepEqual(report.extras.map(row => row.pid), [55]);
  assert.deepEqual([...killable], []);
});
