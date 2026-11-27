// Smoke test for dashboard prefs: POST /prefs persists (token + key checks),
// and the served page carries the saved values, safely escaped.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';

// point homedir() at a scratch dir so the real ~/.skylla is never touched
const home = mkdtempSync(join(tmpdir(), 'skylla-prefs-smoke-'));
process.env.HOME = process.env.USERPROFILE = home;

const { url } = await startServer({ state: { workers: [] }, token: 'secret' });
const at = (path, t = 'secret') => new URL(`${path}?t=${t}`, url);
const post = (key, value, t) => fetch(at('/prefs', t), { method: 'POST', body: JSON.stringify({ key, value }) });
const saved = () => JSON.parse(readFileSync(join(home, '.skylla', 'prefs.json'), 'utf8'));

assert.equal((await post('skylla.theme', 'warm', 'wrong')).status, 401);
await post('skylla.theme', 'warm');
await post('skylla.colw', '</script>$&');
await post('other.key', 'x');
await post('skylla.big', 'x'.repeat(3000));
await post('skylla.num', 5);
assert.deepEqual(saved(), { 'skylla.theme': 'warm', 'skylla.colw': '</script>$&' });

const html = await (await fetch(at('/'))).text();
const m = html.match(/<script>window\.__SKYLLA_PREFS = (.*?);<\/script>/);
assert.ok(m, 'prefs injected');
assert.ok(!m[1].includes('<'), "'<' escaped");
assert.deepEqual(JSON.parse(m[1]), saved());

await post('skylla.colw', null);
assert.deepEqual(saved(), { 'skylla.theme': 'warm' });

rmSync(home, { recursive: true, force: true });
console.log('prefs-smoke: ok');
process.exit(0);
