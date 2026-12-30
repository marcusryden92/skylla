// Instance registry: one file per running skylla in ~/.skylla/instances/<pid>.json.
// Lets each dashboard show tabs for the other skylla windows.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const regDir = () => join(homedir(), '.skylla', 'instances');
const regFile = () => join(regDir(), `${process.pid}.json`);

// Live instances, oldest first. Files left behind by dead processes are removed.
export function listInstances() {
  const dir = regDir();
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    const file = join(dir, f);
    let r;
    try { r = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    try { process.kill(r.pid, 0); } catch { try { unlinkSync(file); } catch {} continue; }
    out.push({ pid: r.pid, port: r.port, token: r.token, cwd: r.cwd, runId: r.runId ?? null,
      provider: r.provider ?? 'claude', startedAt: r.startedAt, self: r.pid === process.pid });
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

// Write (or rewrite) this process's entry.
export function registerInstance({ port, token, cwd, runId, provider, startedAt }) {
  try {
    mkdirSync(regDir(), { recursive: true });
    writeFileSync(regFile(), JSON.stringify({ pid: process.pid, port, token, cwd, runId: runId ?? null, provider, startedAt }));
  } catch { /* best effort */ }
}

export function unregisterInstance() {
  try { unlinkSync(regFile()); } catch {}
}
