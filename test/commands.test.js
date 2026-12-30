import { project, until, received, stop } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initContext, state, prepareRunDir } from '../src/app/context.js';
import { parseArgs } from '../src/util/args.js';
import { handleUserInput as input } from '../src/app/commands.js';
import { startOrchestrator } from '../src/app/orch.js';
import { spawnWorker } from '../src/app/workers.js';
import { readManifest } from '../src/manifest.js';
import { startFromLauncher } from '../src/app/launch.js';

for (const direct of [true, false]) {
  test('context commands on orchestrator and worker / ' + (direct ? 'direct' : 'hosted'), async t => {
    const dir = project();
    const runDir = join(dir, '.skylla', 'runs', 'commands');
    initContext(parseArgs(direct ? ['--direct'] : [], dir), { runDir, runId: 'commands', budget: 10 });
    prepareRunDir();
    t.after(async () => {
      await Promise.all([state.orchestrator, ...state.workers].map(stop));
      if (!direct) await until(() => ['orch', 'review'].every(n => !existsSync(join(runDir, 'hosts', n + '.meta.json'))), 'hosts stopped');
    });
    startOrchestrator();
    state.planApproved = true;
    spawnWorker({ name: 'review', model: 'sonnet', prompt: 'review' });
    const [worker] = state.workers;
    const orch = state.orchestrator;
    await until(() => orch.status === 'idle' && worker.status === 'idle', 'startup');
    for (const [prefix, w] of [['', orch], ['@review ', worker]]) {
      const first = w.sessionIds[0];
      w.contextTokens = 130000;
      w.recyclePending = true;
      input(prefix + '/compact empty');
      await until(() => w.lines.some(l => l.includes('Not enough messages')), 'no-op compact');
      assert.equal(w.contextTokens, 130000);
      assert.ok(!w.handoffFile);
      input(prefix + 'continue');
      input(prefix + '/compact preserve decisions');
      input(prefix + 'after compact');
      await until(() => w.lines.includes('reply after compact'), 'queued turn');
      assert.deepEqual(received(w).filter(x => x.type === 'user').slice(-3).map(x => x.message.content[0].text),
        ['continue', '/compact preserve decisions', 'after compact']);
      assert.deepEqual(w.sessionIds, [first]);
      assert.equal(w.contextTokens, 0);
      assert.equal(w.recyclePending, false);
      assert.equal(w.handoffFile, undefined);
      input(prefix + '/handoff');
      assert.ok(w.handoffFile);
      writeFileSync(w.handoffFile, 'Resume the task');
      w.emit('text', '===HANDOFF_DONE===');
      await until(() => w.generation === 2 && w.status === 'idle', 'handoff');
      assert.match(received(w)[1].message.content[0].text, /handoff/i);
      const cost = w.cost;
      input(prefix + '/clear');
      await until(() => w.generation === 3 && w.ready, 'fresh context');
      assert.equal(w.status, 'idle');
      assert.equal(w.cost, cost);
      assert.equal(w.sessionIds.length, 3);
      assert.ok(w.lines.every(l => !l.includes('reply ')));
      assert.ok(!w.handoffFile);
      assert.equal(state.planApproved, false);
      assert.equal(state.workers[0], worker);
      assert.equal(worker.active, true);
      assert.equal(readManifest(runDir).orchestrator.cleared, true);
    }
    if (direct) {
      await Promise.all([orch, worker].map(stop));
      assert.ok(startFromLauncher({ dir, action: 'resume', runId: 'commands' }).ok);
      assert.equal(state.orchestrator.status, 'idle');
      assert.equal(state.orchestrator.generation, 3);
    }
    input('new task');
    await until(() => state.orchestrator.lines.includes('reply new task'), 'new conversation');
    assert.ok(!readManifest(runDir).orchestrator.cleared);
    assert.deepEqual(received(state.orchestrator).filter(m => m.type === 'user').map(m => m.message.content[0].text), ['new task']);
  });
}
