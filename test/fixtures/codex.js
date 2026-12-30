// Synthetic stdio peer. Fail hard if Skylla gets the order or wire format wrong.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';

const scenario = process.env.SKYLLA_TEST_CODEX;
const threadId = 'thread-123';
const write = obj => console.log(JSON.stringify(obj));
let stage = 0, number = 0, active;
const notify = (method, params) => write({ method, params: { threadId, turnId: active, ...params } });
const complete = (status, items = []) => {
  const turn = { id: active, status, items };
  notify('turn/completed', { turn });
  notify('turn/completed', { turn });
  active = null;
};

for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(line);
  appendFileSync('wire.jsonl', line + '\n');
  const reply = result => write({ id, result });
  if (stage < 6) assert.equal(method, ['initialize', 'initialized', 'account/read', 'model/list', 'model/list', 'thread/start'][stage++]);
  if (method === 'initialize') {
    assert.equal(params.clientInfo.name, 'skylla');
    if (scenario === 'timeout') continue;
    if (scenario === 'invalid') { console.log('broken PRIVATE_VALUE'); continue; }
    if (scenario === 'exit') process.exit(1);
    if (scenario === 'incompatible') { reply({}); continue; }
    reply({ userAgent: 'test' });
  } else if (method === 'initialized') {
    assert.equal(id, undefined);
  } else if (method === 'account/read') {
    assert.equal(params.refreshToken, false);
    reply({ account: { type: scenario === 'wrong' ? 'apiKey' : 'chatgpt', email: 'PRIVATE_VALUE' } });
  } else if (method === 'model/list') {
    assert.equal(params.modelProvider, 'openai');
    if (!params.cursor) reply({ data: [{ model: 'hidden', hidden: true }], nextCursor: 'more' });
    else {
      assert.equal(params.cursor, 'more');
      reply({ data: [{ model: 'Model-A', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] });
    }
  } else if (method === 'thread/start') {
    assert.equal(params.model, 'Model-A');
    assert.equal(params.cwd, process.cwd());
    assert.equal(params.developerInstructions, 'test role');
    assert.equal(params.sandbox, 'read-only');
    assert.equal(params.approvalPolicy, 'never');
    reply({ thread: { id: threadId }, model: params.model, modelProvider: 'openai', cwd: params.cwd,
      sandbox: { type: scenario === 'unsafe' ? 'dangerFullAccess' : 'readOnly' }, approvalPolicy: 'never' });
  } else if (method === 'thread/compact/start') {
    assert.equal(params.threadId, threadId);
    active = 'manual-compact';
    reply({});
    notify('turn/started', { turn: { id: active } });
    complete('completed', [{ type: 'contextCompaction', id: 'compact' }]);
  } else if (method === 'turn/start') {
    assert.ok(!active);
    assert.equal(params.threadId, threadId);
    assert.equal(params.effort, 'high');
    const text = params.input[0].text;
    active = 'turn-' + ++number;
    const final = { type: 'agentMessage', id: 'answer', phase: 'final_answer', text: 'reply ' + text };
    const item = item => notify('item/completed', { item });
    const delta = { method: 'item/agentMessage/delta', params: { threadId, turnId: active, itemId: 'answer', delta: 'å🌲' } };
    const buf = Buffer.from(JSON.stringify(delta) + '\n');
    const split = buf.indexOf('🌲') + 1;
    process.stdout.write(buf.subarray(0, split));
    process.stdout.write(buf.subarray(split));
    reply({ turn: { id: active, status: 'inProgress', items: [] } });
    notify('item/completed', { threadId: 'other', item: final });
    if (text === 'hold') continue;
    if (text === 'fail') { item({ ...final, text: '@@SPAWN {}' }); complete('failed'); continue; }
    if (text === 'unknown') { item({ ...final, phase: null, text: '@@SPAWN {}' }); complete('completed'); continue; }
    if (text === 'tools') {
      item({ type: 'agentMessage', id: 'progress', phase: 'commentary', text: '@@SPAWN {}' });
      notify('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'output' });
      item({ type: 'commandExecution', id: 'cmd', command: 'test' });
      item({ type: 'fileChange', id: 'patch', status: 'declined', changes: [{ path: 'example.md' }] });
      write({ method: 'item/commandExecution/requestApproval', params: { threadId, turnId: active }, id: 1 });
    }
    item(final);
    item(final);
    complete('completed', [final]);
  } else if (method === 'turn/interrupt') {
    assert.equal(params.turnId, active);
    assert.equal(params.threadId, threadId);
    reply({});
    complete('interrupted', [{ id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '@@SPAWN {}' }]);
  } else {
    assert.equal(id, 1);
    assert.equal(result.decision, 'decline');
  }
}
