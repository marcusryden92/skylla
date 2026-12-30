import { project } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from '../src/worker.js';
import { state, ctx } from '../src/app/context.js';
import { handleUserInput as input } from '../src/app/commands.js';
import { registerProvider } from '../src/providers/index.js';
import { openai, CodexSession } from '../src/providers/openai/session.js';
import { checkConfig, policyFor } from '../src/providers/openai/policy.js';
import { serializeWorker } from '../src/util/snapshot.js';

registerProvider({
  ...openai,
  id: 'test-openai',
  createSession(opts) {
    const session = new CodexSession(opts);
    session.wire = [];
    session.client.write = message => session.wire.push(message);
    session.open = () => {
      session.effectiveMode = opts.permissionMode;
      session.threadId = 'thread-' + opts.name;
      session.turn = { id: 'turn', items: new Set() };
      session.emit('ready', session.threadId);
    };
    return session;
  },
});

function setup(mode = 'manual') {
  const root = project();
  const make = name => {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const worker = new Worker({ name, cwd, provider: 'test-openai', permissionMode: mode });
    worker.start();
    return worker;
  };
  state.launcher = false;
  state.orchestrator = make('orch');
  state.workers = [make('one'), make('two')];
  state.permMode = mode;
  ctx.rerender = () => {};
  ctx.cli = { autoApprove: true };
  return state.workers;
}

function request(w, id, fields, method = 'item/tool/call') {
  const s = w.session;
  s.client.emit('request', {
    id, method, params: { threadId: s.threadId, turnId: s.turn.id, itemId: 'item', callId: 'call-' + id, ...fields },
  });
}

const edit = path => ({ tool: 'skylla_edit', arguments: { path, before: '', after: 'created' } });
const ask = { tool: 'skylla_ask', arguments: { question: 'Continue?' } };

test('manual approvals bind to a single worker, generation and card', () => {
  const [a, b] = setup();
  request(a, 1, edit('test.txt'));
  request(b, 1, edit('test.txt'));
  const aid = serializeWorker(a).perm.id;
  const bid = serializeWorker(b).perm.id;
  assert.notEqual(aid, bid);
  assert.equal(a.permRequests[0].generation, 1);
  assert.equal(a.permRequests[0].itemId, 'call-1');
  assert.equal(a.session.wire.length, 0, 'plan auto-approval must not grant an edit');
  input('@two /allow', aid);
  assert.equal(b.session.wire.length, 0);
  input('@one /allow', aid);
  assert.equal(readFileSync(join(a.cwd, 'test.txt'), 'utf8'), 'created');
  assert.equal(existsSync(join(b.cwd, 'test.txt')), false);
  input('@two /deny', bid);
  assert.equal(b.session.wire[0].result.success, false);
  request(a, 1, edit('second.txt'));
  input('@one /allow', aid);
  assert.equal(existsSync(join(a.cwd, 'second.txt')), false);
  assert.equal(a.permRequests.length, 1);
  a.session.client.emit('notification', { method: 'serverRequest/resolved', params: { requestId: 1, threadId: a.session.threadId } });
  assert.equal(a.permRequests.length, 0);
});

test('same question labels retain distinct IDs and skipped questions receive no approval', () => {
  const [a] = setup();
  request(a, 5, { questions: ['q1', 'q2'].map(id => ({ id, question: 'Which?' })) }, 'item/tool/requestUserInput');
  const perm = serializeWorker(a).perm;
  assert.deepEqual(perm.questions.map(q => q.id), ['q1', 'q2']);
  input('@one /allow', perm.id);
  assert.equal(a.session.wire.length, 0);
  input('@one /answer {"q1":"A","q2":"B"}', perm.id);
  assert.deepEqual(a.session.wire[0].result.answers, { q1: { answers: ['A'] }, q2: { answers: ['B'] } });
  request(a, 6, ask);
  input('@one /deny');
  assert.equal(a.session.wire[1].result.success, false);
  request(a, 7, ask);
  input('@one /answer proceed');
  assert.equal(a.session.wire[2].result.contentItems[0].text, 'proceed');
  request(a, 8, edit('never.txt'));
  a.session.client.request = async () => ({});
  input('@one /stop');
  assert.equal(a.permRequests.length, 0);
  assert.equal(a.session.wire.at(-1).result.success, false);
  assert.equal(existsSync(join(a.cwd, 'never.txt')), false);
});

test('workspace edits are confined to the assigned tree and reject changed targets', () => {
  const [a,b] = setup('acceptEdits');
  symlinkSync(b.cwd, join(a.cwd, 'outside'), 'junction');
  request(a, 1, edit('local.txt'));
  assert.equal(readFileSync(join(a.cwd, 'local.txt'), 'utf8'), 'created');
  request(a, 2, { tool: 'skylla_edit', arguments: { path: 'local.txt', before: 'created', after: 'ok' } });
  request(a, 3, { tool: 'skylla_read', arguments: { path: 'local.txt' } });
  assert.equal(a.session.wire.at(-1).result.contentItems[0].text, 'ok');
  for (const path of ['../two/leak', 'outside/leak', '.git/config', '.skylla/run', '.env', join(b.cwd, 'leak'), 'local.txt']) {
    request(a, 4, edit(path));
    assert.equal(a.session.wire.at(-1).result.success, false);
  }
  assert.equal(existsSync(join(b.cwd, 'leak')), false);
  const [manual] = setup();
  request(manual, 1, edit('race.txt'));
  writeFileSync(join(manual.cwd, 'race.txt'), 'user contents');
  input('@one /allow');
  assert.equal(readFileSync(join(manual.cwd, 'race.txt'), 'utf8'), 'user contents');
  assert.equal(manual.session.wire.at(-1).result.success, false);
});

test('native execution and broad grants are refused under all supported policies', () => {
  for (const mode of openai.modes) {
    const [a] = setup(mode);
    const policy = policyFor(mode);
    assert.ok(policy.isolatedDynamicTools);
    assert.deepEqual(policy.environments, []);
    const expected = ['skylla_list', 'skylla_read', 'skylla_edit', 'skylla_ask', 'skylla_handoff'];
    if (mode === 'bypassPermissions') expected.push('skylla_run');
    assert.deepEqual(policy.dynamicTools.map(t => t.name), expected);
    for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']) {
      request(a, 1, { command: 'harmless-stand-in', grantRoot: a.cwd }, method);
      assert.equal(a.session.wire.at(-1).result.decision, 'decline');
    }
    request(a, 2, { permissions: { network: { enabled: true } } }, 'item/permissions/requestApproval');
    assert.deepEqual(a.session.wire.at(-1).result.permissions, {});
    for (const tool of ['exec_command', 'spawn_agent', 'unknown']) {
      request(a, 3, { tool });
      assert.equal(a.session.wire.at(-1).result.success, false);
    }
    request(a, 4, { ...edit('bad'), turnId: 'expired' });
    assert.equal(a.session.wire.at(-1).result.success, false);
    assert.equal(a.permRequests.length, 0);
    input('/mode bypass');
    assert.equal(state.permMode, mode);
    assert.equal(a.effectiveMode, mode);
  }
  assert.throws(() => policyFor('auto'), /Unsupported/);
});

test('managed restrictions stop Bypass before opening a thread', async () => {
  for (const requirements of [{ allowedSandboxModes: ['workspace-write'] }, { network: { enabled: false } },
    { allowedApprovalPolicies: ['on-request'] }]) {
    const client = { request: async () => ({ requirements }) };
    await assert.rejects(checkConfig(client, '.', 'bypassPermissions'), /do not authorize Codex Bypass/);
  }
});

test('only Bypass executes commands and interruption drops late results', async () => {
  const tool = { tool: 'skylla_run', arguments: { command: ['python', '-V'] } };
  for (const mode of ['manual', 'acceptEdits']) {
    const [w] = setup(mode);
    request(w, 1, tool);
    assert.equal(w.session.wire[0].result.success, false);
  }
  const [w] = setup('bypassPermissions');
  request(w, 1, edit('auto.txt'));
  assert.equal(readFileSync(join(w.cwd, 'auto.txt'), 'utf8'), 'created');
  const calls = [];
  let finish;
  w.session.client.request = async (method, params) => {
    calls.push({ method, params });
    if (method === 'command/exec') return new Promise(resolve => { finish = resolve; });
  };
  request(w, 2, { ...tool, turnId: 'wrong' });
  request(w, 3, { ...tool, arguments: { command: 'python -V' } });
  assert.equal(calls.length, 0);
  request(w, 4, tool);
  request(w, 4, tool);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.cwd, w.cwd);
  input('@one /stop');
  assert.equal(calls[1].method, 'command/exec/terminate');
  assert.equal(calls[1].params.processId, calls[0].params.processId);
  finish({ exitCode: 0, stdout: 'late result', stderr: '' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(w.session.wire.filter(r => r.id === 4).map(r => r.result.success), [false]);
});
