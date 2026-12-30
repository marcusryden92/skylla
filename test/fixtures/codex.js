// Synthetic stdio peer. Fail hard if Skylla gets the order or wire format wrong.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
import { orchestrationReply } from './orchestration.js';
import { fakeAuth } from './auth.js';

if (await fakeAuth('openai', process.argv.slice(2))) process.exit();
const scenario = process.env.SKYLLA_TEST_CODEX;
const orchestration = scenario === 'orchestration';
const disabled = ['shell_tool', 'multi_agent', 'multi_agent_v2', 'code_mode', 'apps', 'plugins', 'hooks'];
for (const name of disabled) assert.equal(process.argv[process.argv.indexOf(name) - 1], '--disable');
const threadId = 'thread-123';
const write = obj => console.log(JSON.stringify(obj));
let stage = 0, number = 0, active;
let total = 0;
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
  if (stage < 9) assert.equal(method, ['initialize', 'initialized', 'account/read', 'model/list', 'model/list', 'configRequirements/read', 'config/read', 'thread/start', 'experimentalFeature/list'][stage++]);
  if (method === 'initialize') {
    assert.equal(params.clientInfo.name, 'skylla');
    assert.equal(params.capabilities.experimentalApi, true);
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
      reply({ data: ['Model-A', 'gpt-6.3-astra', 'gpt-6-luna'].map(model => ({
        model, isDefault: model === (orchestration ? 'gpt-6.3-astra' : 'Model-A'), supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
      })) });
    }
  } else if (method === 'configRequirements/read') {
    reply({ requirements: scenario === 'managed' ? { allowedSandboxModes: ['read-only'] } : null });
  } else if (method === 'config/read') {
    reply({ config: { web_search: 'disabled', features: Object.fromEntries(disabled.map(n => [n, false])) } });
  } else if (method === 'experimentalFeature/list') {
    assert.equal(params.threadId, threadId);
    reply({ data: disabled.map(name => ({ name, enabled: scenario === name })) });
  } else if (method === 'thread/start') {
    assert.ok(['Model-A', 'gpt-6.3-astra', 'gpt-6-luna'].includes(params.model));
    assert.equal(params.cwd, process.cwd());
    if (scenario !== 'recovery' && !orchestration) assert.ok(params.developerInstructions.startsWith('test role\n'));
    assert.equal(params.sandbox, 'read-only');
    assert.equal(params.ephemeral, true);
    assert.equal(params.isolatedDynamicTools, true);
    assert.deepEqual(params.environments, []);
    const tools = ['skylla_list', 'skylla_read', 'skylla_edit', 'skylla_ask', 'skylla_handoff'];
    if (params.developerInstructions.includes('Use skylla_run for commands')) tools.push('skylla_run');
    assert.deepEqual(params.dynamicTools.map(t => t.name), tools);
    assert.equal(params.approvalPolicy, 'on-request');
    assert.equal(params.approvalsReviewer, 'user');
    reply({ thread: { id: threadId }, model: params.model, modelProvider: 'openai', cwd: params.cwd,
      isolatedDynamicTools: scenario !== 'native',
      sandbox: { type: scenario === 'unsafe' ? 'dangerFullAccess' : 'readOnly', networkAccess: false },
      approvalPolicy: params.approvalPolicy, approvalsReviewer: params.approvalsReviewer });
  } else if (method === 'command/exec') {
    assert.deepEqual(params.command, ['git', 'status', '--short']);
    assert.equal(params.cwd, process.cwd());
    assert.deepEqual(params.sandboxPolicy, { type: 'dangerFullAccess' });
    reply({ exitCode: 0, stdout: 'fixture status', stderr: '' });
  } else if (method === 'account/rateLimits/read') {
    reply({ rateLimits: { primary: { usedPercent: 33, windowDurationMins: 300, resetsAt: 123 }, credits: 'PRIVATE_VALUE' } });
  } else if (method === 'thread/compact/start') {
    assert.equal(params.threadId, threadId);
    active = 'manual-compact';
    reply({});
    notify('turn/started', { turn: { id: active } });
    complete('completed', [{ type: 'contextCompaction', id: 'compact' }]);
  } else if (method === 'turn/start') {
    assert.ok(!active);
    assert.equal(params.threadId, threadId);
    if (!orchestration) assert.equal(params.effort, 'high');
    const text = params.input[0].text;
    active = 'turn-' + ++number;
    const final = { type: 'agentMessage', id: 'answer', phase: 'final_answer',
      text: (orchestration ? orchestrationReply(text, 'gpt-6-luna') : undefined) ?? 'reply ' + text };
    const item = item => notify('item/completed', { item });
    const delta = { method: 'item/agentMessage/delta', params: { threadId, turnId: active, itemId: 'answer', delta: 'å🌲' } };
    const buf = Buffer.from(JSON.stringify(delta) + '\n');
    const split = buf.indexOf('🌲') + 1;
    process.stdout.write(buf.subarray(0, split));
    process.stdout.write(buf.subarray(split));
    reply({ turn: { id: active, status: 'inProgress', items: [] } });
    notify('item/completed', { threadId: 'other', item: final });
    if (text.startsWith('metered') || orchestration) {
      const tokens = n => ({ inputTokens: 2000 * n, cachedInputTokens: 500 * n, cacheWriteInputTokens: 250 * n,
        outputTokens: 1000 * n, reasoningOutputTokens: 700 * n, totalTokens: 3000 * n });
      const tokenUsage = { last: tokens(1), total: tokens(++total), modelContextWindow: 12_000 };
      notify('thread/tokenUsage/updated', { threadId: 'other', tokenUsage: { ...tokenUsage, total: tokens(100) } });
      notify('thread/tokenUsage/updated', { tokenUsage });
      notify('thread/tokenUsage/updated', { tokenUsage });
    }
    if (text === 'hold' || text === 'lost child') continue;
    if (text === 'check status' || text.endsWith('\nNew input:\ncheck status')) {
      write({ method: 'item/tool/call', params: { threadId, turnId: active, callId: 'cmd', tool: 'skylla_run',
        arguments: { command: ['git', 'status', '--short'] } }, id: 4 });
      continue;
    }
    if (text === 'approval') {
      write({ method: 'item/tool/call', params: { threadId, turnId: active, callId: 'ask', tool: 'skylla_ask',
        arguments: { question: 'Continue?' } }, id: orchestration ? 3 : 1 });
      continue;
    }
    if (text === 'broken wire') { console.log('not json'); continue; }
    if (orchestration && text.startsWith('[system] Use skylla_handoff')) {
      if (text.includes('cancel fixture')) continue;
      if (text.includes('missing fixture')) {
        complete('completed', [{ ...final, text: '===HANDOFF_DONE===' }]);
        continue;
      }
      write({ method: 'item/tool/call', params: { threadId, turnId: active, callId: 'handoff',
        tool: 'skylla_handoff', arguments: { content: 'Continue the fixture review' } }, id: 2 });
      continue;
    }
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
  } else if (orchestration && id === 4) {
    assert.ok(result.success);
    assert.match(result.contentItems[0].text, /Exit 0\nfixture status/);
    complete('completed', [{ type: 'agentMessage', id: 'answer', phase: 'final_answer', text: 'Status checked.' }]);
  } else if (orchestration && id === 3) {
    complete('completed', [{ type: 'agentMessage', id: 'answer', phase: 'final_answer', text: 'Question answered.' }]);
  } else if (orchestration && id === 2) {
    assert.equal(result.success, true);
    complete('completed', [{ type: 'agentMessage', id: 'answer', phase: 'final_answer', text: '===HANDOFF_DONE===' }]);
  } else {
    assert.equal(id, 1);
    assert.equal(result.decision, 'decline');
  }
}
