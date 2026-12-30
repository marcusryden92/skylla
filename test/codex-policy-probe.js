// Optional integration test with the installed CLI and a loopback-only model fixture.
// Run with node test/codex-policy-probe.js. No login or live inference.
// With --bypass the probe also executes git --version in the temporary project.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexClient } from '../src/providers/openai/client.js';
import { resolveCodexCommand } from '../src/providers/openai/command.js';
import { policyArgs, policyFor, verifyPolicy } from '../src/providers/openai/policy.js';

const cli = resolveCodexCommand();
const bypass = process.argv.includes('--bypass');
const mode = bypass ? 'bypassPermissions' : 'manual';
assert.ok(cli, 'Install Codex CLI to run this probe');
const root = mkdtempSync(join(tmpdir(), 'skylla policy '));
const cwd = join(root, 'project');
const home = join(root, 'home');
mkdirSync(cwd);
mkdirSync(home);
const client = new CodexClient({ cwd, timeout: 10000 });
const server = createServer();
let timer;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  writeFileSync(join(home, 'config.toml'), `model_provider="fixture"
[model_providers.fixture]
name="Fixture"
base_url="http://127.0.0.1:${server.address().port}/v1"
wire_api="responses"
`);
  const env = { CODEX_HOME: home, HOME: home, USERPROFILE: home };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'ComSpec', 'PATHEXT'])
    if (process.env[key]) env[key] = process.env[key];
  client.transport.launch({ bin: cli.bin, args: [...cli.args, 'app-server', ...policyArgs], env });
  await client.request('initialize', { clientInfo: { name: 'skylla', version: '0.1.0' }, capabilities: { experimentalApi: true } });
  client.write({ method: 'initialized', params: {} });
  const started = await client.request('thread/start', {
    model: 'gpt-6.3-astra', modelProvider: 'fixture', cwd, ...policyFor(mode),
    baseInstructions: 'Test fixture', developerInstructions: 'Test fixture',
  });
  assert.equal(started.modelProvider, 'fixture');
  await verifyPolicy(client, started, cwd, mode);
  if (bypass) {
    const output = await client.request('command/exec', {
      cwd, processId: 'probe', command: ['git', '--version'], timeoutMs: 5000,
      outputBytesCap: 32768, sandboxPolicy: { type: 'dangerFullAccess' },
    });
    assert.equal(output.exitCode, 0);
    assert.match(output.stdout, /git version/);
  }
  const capture = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('No local model request received')), 10000);
    server.on('request', (req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        if (req.url === '/v1/responses') resolve(body);
        res.writeHead(400).end('{}');
      });
    });
  });
  const [, body] = await Promise.all([
    client.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'fixture' }] }),
    capture,
  ]);
  const request = JSON.stringify(JSON.parse(body));
  assert.equal(request.includes('skylla_run'), bypass);
  for (const tool of ['skylla_list', 'skylla_read', 'skylla_edit', 'skylla_ask', 'skylla_handoff'])
    assert.ok(request.includes(tool), 'Missing tool ' + tool);
  for (const name of ['spawn_agent', 'exec_command', 'shell_command', 'apply_patch', 'write_stdin'])
    assert.ok(!request.includes(name), 'Unexpected native tool ' + name);
  console.log(`Codex ${mode} policy probe passed. Skylla tools present, native model tools absent.`);
} finally {
  clearTimeout(timer);
  const closed = client.pid ? once(client, 'exit') : null;
  client.close();
  await closed;
  server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
