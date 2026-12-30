// Runs in a folder, most recently ACTIVE first (not most recently created):
// resuming should land on the conversation you were last working in, not on
// whichever run happened to be started last.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readManifest } from './manifest.js';
import { getProvider } from './providers/index.js';
import { formatSpend } from './util/spend.js';

// The timestamp remains useful in the UI. New windows can open in the same second.
export const newRunId = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '-' + randomUUID().slice(0, 8);

const clean = s => String(s).replace(/[*#>`_]/g, '').replace(/\s+/g, ' ').trim();
const firstLine = text => (String(text).split('\n').map(clean).find(l => l.length > 3) ?? '').slice(0, 140);

export function listRuns(runsDir) {
  if (!existsSync(runsDir)) return [];
  const out = [];
  for (const id of readdirSync(runsDir)) {
    const mf = join(runsDir, id, 'manifest.json');
    if (!existsSync(mf)) continue;
    let m = {};
    try { m = readManifest(join(runsDir, id)); } catch { /* unreadable: still listable */ }
    let replies = [];
    try { replies = readFileSync(join(runsDir, id, 'orch.log'), 'utf8').split('\n---\n').filter(r => r.trim()); } catch { /* none yet */ }
    const history = m.provider && !m.title && getProvider(m.provider).firstUserMessage?.(
      m.cwd, m.orchestrator.sessions[0], join(runsDir, id), m.orchestrator, m.permMode);
    const title = m.title || firstLine(history || '');
    out.push({
      id, provider: m.provider ?? null,
      continuedFrom: m.continuedFrom,
      title: title || firstLine(replies[0] ?? '') || '(no messages)',
      titleFromTask: !!title,
      last: replies.length > 1 ? firstLine(replies.at(-1)) : '', // where it left off
      replies: replies.length,
      lastActive: statSync(mf).mtimeMs, // the manifest is rewritten after every turn
      cost: m.totalCost ?? 0,
      spendLabel: formatSpend({
        cost: m.totalCost,
        incomplete: [m.orchestrator, ...(m.workers ?? [])].some(w => w?.meteringGap || w?.meteringPending),
      }, m.provider),
      orch: m.orchestrator?.model ?? '?',
      workers: (m.workers ?? []).filter(w => !w.retired).length,
    });
  }
  return out.sort((a, b) => b.lastActive - a.lastActive);
}
