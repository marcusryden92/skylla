import { project, stop, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handlers } from '../src/app/dashboard-handlers.js';
import { closeCodexRun } from '../src/app/launch.js';
import { ctx, initContext, state } from '../src/app/context.js';
import { parseArgs } from '../src/util/args.js';
import { snapshot } from '../src/util/snapshot.js';
import { startServer } from '../src/server.js';

process.env.SKYLLA_CODEX_CLI = fileURLToPath(new URL('./fixtures/codex.js', import.meta.url));
process.env.SKYLLA_TEST_CODEX = 'orchestration';

function http(root, path, body, token = 'token') {
  const url = new URL(path, root);
  url.searchParams.set('t', token);
  return new Promise((resolve, reject) => {
    const req = request(url, { method: body === undefined ? 'GET' : 'POST' }, res => {
      res.setEncoding('utf8');
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, raw, json: () => JSON.parse(raw) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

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
  assert.deepEqual(catalog.modes, ['acceptEdits', 'manual']);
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
