import { project, stop, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handlers } from '../src/app/dashboard-handlers.js';
import { closeCodexRun } from '../src/app/launch.js';
import { ctx, initContext, state } from '../src/app/context.js';
import { parseArgs } from '../src/util/args.js';
import { snapshot } from '../src/util/snapshot.js';
import { startServer } from '../src/server.js';
import { readManifest } from '../src/manifest.js';

process.env.SKYLLA_CODEX_CLI = fileURLToPath(new URL('./fixtures/codex.js', import.meta.url));
process.env.SKYLLA_TEST_CODEX = 'orchestration';

function http(root, path, body, token = 'token', headers) {
  const url = new URL(path, root);
  url.searchParams.set('t', token);
  return new Promise((resolve, reject) => {
    const req = request(url, { method: body === undefined ? 'GET' : 'POST', headers }, res => {
      res.setEncoding('utf8');
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, raw, json: () => JSON.parse(raw) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('Codex Bypass requires local dashboard input and permits Electron shutdown', async t => {
  const cwd = project();
  initContext(parseArgs([], cwd), { budget: 10, startIdle: true });
  let closed = false;
  const { url, close } = await startServer({ state, token: 'token', ...handlers,
    onQuit: ({ electron }) => { closed = electron; return { ok: true }; } });
  t.after(async () => { await closeCodexRun({ cancel: true }); await close(); });
  const launch = { provider: 'openai', mode: 'bypassPermissions' };
  const headers = { origin: new URL(url).origin };
  assert.equal((await http(url, '/start', launch)).json().ok, false);
  assert.equal((await http(url, '/start', launch, 'token', headers)).json().ok, true);
  await until(() => state.orchestrator.ready, 'Bypass ready');
  assert.equal(snapshot(state).controls.shell, true);
  assert.equal((await http(url, '/send', { text: 'blocked' })).status, 403);
  assert.equal((await http(url, '/send', { text: 'check status' }, 'token', headers)).status, 204);
  await until(() => state.orchestrator.lines.includes('Status checked.'), 'Bypass tool completed');
  assert.equal((await http(url, '/window-closed', {})).status, 200);
  assert.equal(closed, true);
});

test('HTTP provider selection validates input, carries provider ownership and scopes preferences', async t => {
  const cwd = project();
  initContext(parseArgs(['--direct'], cwd), { budget: 10, startIdle: true });
  const { url, close } = await startServer({ state, token: 'token', ...handlers });
  t.after(async () => {
    if (state.provider === 'openai') await closeCodexRun({ cancel: true });
    else await stop(state.orchestrator);
    await close();
  });
  const get = path => http(url, path);
  const post = (path, body) => http(url, path, body);
  assert.equal((await http(url, '/catalog?provider=openai', undefined, 'wrong')).status, 401);
  assert.equal((await http(url, '/start', { provider: 'openai' }, 'wrong')).status, 401);
  const catalog = (await get('/catalog?provider=openai')).json();
  assert.equal(catalog.provider, 'openai');
  assert.deepEqual(catalog.modes, ['acceptEdits', 'manual', 'bypassPermissions']);
  assert.ok(catalog.models.some(m => m.id === 'Model-A' && !m.priced));
  assert.doesNotMatch(JSON.stringify(catalog), /PRIVATE_VALUE|executable|auth/);
  const invalid = [
    { provider: 'unknown' },
    { provider: 'openai', model: 'gpt-6.3-astra -C elsewhere' },
    { provider: 'openai', model: 'gpt-6.3-astra', mode: 'bypassPermissions' },
    { provider: 'openai', model: 'gpt-6.3-astra', effort: 'max' },
    { provider: 'openai', model: 'model-a' },
    { provider: 'openai', model: 'Model-A' },
    { provider: 'openai', budget: 'invalid' },
  ];
  for (const body of invalid) assert.equal((await post('/start', body)).json().ok, false);
  assert.equal(state.launcher, true);
  assert.equal(existsSync(join(cwd, '.skylla', 'runs')), false);

  for (const [key, value] of [
    ['skylla.launcherProvider', 'openai'], ['skylla.launcherModel', 'sonnet'],
    ['skylla.launcherModel.openai', 'gpt-6-luna'], ['skylla.launcherMode.openai', 'manual'],
  ]) await post('/prefs', { key, value });
  const html = (await get('/')).raw;
  assert.match(html, /"skylla.launcherModel":"sonnet"/);
  assert.match(html, /"skylla.launcherModel.openai":"gpt-6-luna"/);

  assert.equal((await post('/start', { provider: 'openai', model: 'gpt-6-luna', mode: 'manual', budget: 2 })).json().ok, true);
  await until(() => state.orchestrator.ready, 'Codex selected');
  const view = snapshot(state);
  assert.equal(view.orchestrator.model, 'gpt-6-luna');
  assert.equal(view.orchestrator.controls.model, 'handoff');
  assert.equal(view.controls.restart, false);
  assert.equal(view.controls.shell, false);
  assert.equal(view.orchestrator.contextPct, null);
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_VALUE/);
  const codexId = state.runDir.split(/[\\/]/).at(-1);
  const launchLog = join(cwd, 'launch.json');
  ctx.entry = join(cwd, 'launcher.mjs');
  writeFileSync(ctx.entry, 'import { writeFileSync } from "node:fs";\n' +
    `writeFileSync(${JSON.stringify(launchLog)}, JSON.stringify(process.argv.slice(2)));\n`);
  assert.equal((await post('/open', {
    dir: cwd, mode: 'new', provider: 'openai', model: 'gpt-6-luna', permMode: 'manual', effort: 'high',
  })).json().ok, true);
  await until(() => existsSync(launchLog), 'new window args');
  assert.deepEqual(JSON.parse(readFileSync(launchLog, 'utf8')), [
    '-C', cwd, '--provider', 'openai', '--mode', 'manual', '--orch-model', 'gpt-6-luna', '--effort', 'high',
  ]);
  assert.equal((await post('/open', { dir: cwd, mode: 'resume', runId: codexId })).json().ok, true);
  await until(() => readFileSync(launchLog, 'utf8').includes('"resume"'), 'saved window args');
  assert.deepEqual(JSON.parse(readFileSync(launchLog, 'utf8')), ['-C', cwd, '--provider', 'openai', 'resume', codexId]);
  assert.equal((await post('/open', { dir: project(), mode: 'current', provider: 'claude', model: 'sonnet' })).json().ok, true);
  await until(() => state.orchestrator.ready, 'folder switched to Claude');
  assert.equal(snapshot(state).provider, 'claude');
  assert.equal((await post('/start', { dir: cwd, action: 'resume', runId: codexId, provider: 'claude' })).json().ok, false);
  assert.equal((await post('/start', { dir: cwd, action: 'resume', runId: codexId })).json().ok, true);
  await until(() => state.orchestrator.ready, 'saved Codex provider');
  assert.equal(state.orchestrator.provider, 'openai');
  assert.equal(state.permMode, 'manual');
  assert.equal((await post('/upload?name=test.txt', 'text')).status, 409);

  const savedManifest = readFileSync(join(state.runDir, 'manifest.json'), 'utf8');
  process.env.SKYLLA_DISABLE_OPENAI = '1';
  t.after(() => { delete process.env.SKYLLA_DISABLE_OPENAI; });
  assert.match((await post('/start', { dir: project(), provider: 'openai' })).json().text, /paused/);
  assert.match((await get('/catalog?provider=openai')).json().text, /paused/);
  assert.equal(readFileSync(join(state.runDir, 'manifest.json'), 'utf8'), savedManifest);
  assert.equal((await post('/open', { dir: project(), mode: 'current', provider: 'claude' })).json().ok, true);
  await until(() => state.orchestrator.ready, 'Claude still starts with Codex paused');
});

test('local dashboard can sign in to both providers independently', async t => {
  const cwd = project();
  process.env.SKYLLA_TEST_AUTH_DIR = cwd;
  process.env.SKYLLA_TEST_AUTH_FAIL = 'claude';
  initContext(parseArgs(['--direct'], cwd), { budget: 10, startIdle: true });
  const { url, close } = await startServer({ state, token: 'token', ...handlers });
  t.after(async () => {
    await close();
    delete process.env.SKYLLA_TEST_AUTH_DIR;
    delete process.env.SKYLLA_TEST_AUTH_FAIL;
  });
  const path = provider => '/provider-auth?provider=' + provider;
  const auth = (provider, start = false) => http(url, path(provider), start ? {} : undefined, 'token', { origin: new URL(url).origin });
  async function waitForStatus(provider, expected) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if ((await auth(provider)).json().status === expected) return;
      await delay(30);
    }
    assert.fail(`${provider} did not report ${expected}`);
  }

  assert.equal((await http(url, path('claude'), {}, 'wrong')).status, 401);
  assert.equal((await http(url, path('openai'), {}, 'token', { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await http(url, path('openai'), undefined, 'token', { host: 'tunnel.invalid' })).status, 403);
  assert.equal((await auth('unknown', true)).status, 400);
  assert.deepEqual((await auth('claude')).json(), { provider: 'claude', status: 'signed-out' });
  assert.deepEqual((await auth('openai')).json(), { provider: 'openai', status: 'signed-out' });
  const concurrent = await Promise.all([auth('openai', true), auth('openai', true), auth('claude', true)]);
  assert.ok(concurrent.every(reply => reply.json().status === 'pending'));
  await Promise.all([waitForStatus('openai', 'signed-in'), waitForStatus('claude', 'failed')]);
  assert.equal(readFileSync(join(cwd, 'openai.attempts'), 'utf8'), 'login\n');
  delete process.env.SKYLLA_TEST_AUTH_FAIL;
  assert.equal((await auth('claude', true)).json().status, 'pending');
  await waitForStatus('claude', 'signed-in');
  assert.deepEqual((await auth('claude')).json(), { provider: 'claude', status: 'signed-in' });
  assert.deepEqual((await auth('openai')).json(), { provider: 'openai', status: 'signed-in' });
  assert.equal(state.launcher, true);
});

test('switches providers with only the reviewed handoff and a resumable source run', async t => {
  const cwd = project();
  initContext(parseArgs(['--direct', '--auto-approve'], cwd), { budget: 10, startIdle: true });
  const { url, close } = await startServer({ state, token: 'token', ...handlers });
  t.after(async () => {
    if (state.provider === 'openai') await closeCodexRun({ cancel: true });
    else await stop(state.orchestrator);
    await close();
  });
  const path = '/provider-continuation';
  const get = () => http(url, path);
  const post = (body, origin = new URL(url).origin) => http(url, path, body, 'token', { origin });
  assert.equal((await http(url, '/start', { provider: 'claude', budget: 2, task: 'Source-only detail' })).json().ok, true);
  await until(() => state.orchestrator.lastReply && state.orchestrator.status === 'idle', 'source turn');
  const source = state.orchestrator;
  const sourceRunDir = state.runDir;
  const [originalSession] = source.sessionIds;
  const preview = (await get()).json();
  assert.equal(preview.provider, 'openai');
  assert.match(preview.draft, /Source-only detail/);
  assert.equal(preview.budget, 1.8);
  const input = { runId: preview.sourceId, provider: preview.provider, model: 'gpt-6-luna', handoff: 'Reviewed fixture goal' };
  assert.equal((await post(input, 'https://other.invalid')).status, 403);
  assert.match((await post({ ...input, runId: 'stale' })).json().text, /source run changed/);
  assert.match((await post({ ...input, model: 'Model-A' })).json().text, /rates are unavailable/);
  assert.equal(state.orchestrator, source);
  assert.equal(source.active, true);

  assert.equal((await post(input)).json().ok, true);
  await until(() => state.orchestrator.lastReply && state.orchestrator.status === 'idle', 'destination turn');
  const destinationDir = state.runDir;
  const destination = readManifest(destinationDir);
  assert.equal(state.provider, 'openai');
  assert.equal(state.orchestrator.model, 'gpt-6-luna');
  assert.equal(state.permMode, 'manual');
  assert.equal(destination.continuedFrom, preview.sourceId);
  assert.equal(destination.budget, 1.8);
  assert.equal(destination.planApproved, false);
  assert.deepEqual(destination.workers, []);
  assert.equal(source.active, false);
  assert.deepEqual(readManifest(sourceRunDir, { resume: true }).orchestrator.sessions, [originalSession]);
  const context = state.orchestrator.adapter.readRecovery(destinationDir, state.orchestrator);
  assert.match(context, /Reviewed fixture goal/);
  assert.doesNotMatch(context, /Source-only detail/);

  const reverse = (await get()).json();
  assert.equal(reverse.provider, 'claude');
  assert.equal((await post({ runId: reverse.sourceId, provider: 'claude', model: 'haiku', handoff: 'Continue on Haiku' })).json().ok, true);
  await until(() => state.orchestrator.lastReply && state.orchestrator.status === 'idle', 'reverse handoff');
  assert.equal(state.provider, 'claude');
  assert.equal(readManifest(state.runDir).continuedFrom, reverse.sourceId);
  assert.match(state.orchestrator.lastReply, /Continue on Haiku/);
  assert.equal((await http(url, '/start', { action: 'resume', runId: preview.sourceId })).json().ok, true);
  await until(() => state.orchestrator.ready, 'original run resumed');
  assert.equal(state.runDir, sourceRunDir);
  assert.equal(state.continuedFrom, undefined);
  assert.deepEqual(state.orchestrator.sessionIds, [originalSession]);
});
