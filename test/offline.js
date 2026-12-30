// Import before any Skylla modules that resolve a CLI or cache homedir().
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { after } from 'node:test';

export const home = mkdtempSync(join(tmpdir(), 'skylla test '));
process.env.USERPROFILE = process.env.HOME = home;
process.env.SKYLLA_CLAUDE_CLI = fileURLToPath(new URL('./fixtures/claude.js', import.meta.url));
globalThis.fetch = () => { throw new Error('unexpected network request in offline test'); };
after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

export function project() {
  return mkdtempSync(join(home, 'project '));
}

export async function until(condition, description) {
  const deadline = Date.now() + 8000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for ' + description);
    await delay(15);
  }
}

export function received(w) {
  return readFileSync(join(w.cwd, w.sessionIds.at(-1) + '.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
}

export async function stop(w) {
  if (!w?.active) return;
  w.kill();
  await until(() => !w.active, w.name + ' exit');
}
