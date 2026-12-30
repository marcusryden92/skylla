import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { getProvider } from './providers/index.js';

const VERSION = 1;
const record = v => v && typeof v === 'object' && !Array.isArray(v);
const present = v => typeof v === 'string' && v.length > 0;

// No file writes here. Listing a run must neither migrate it nor change its mtime.
export function normalizeManifest(raw) {
  if (!record(raw)) throw new Error('Invalid run manifest');
  const legacy = !Object.hasOwn(raw, 'schemaVersion') && !Object.hasOwn(raw, 'provider');
  if (!legacy && raw.schemaVersion !== VERSION) throw new Error('Unsupported manifest version');
  const provider = legacy ? 'claude' : raw.provider;
  if (!present(provider)) throw new Error('Missing run provider');
  getProvider(provider);
  if ((raw.totalCost != null && (!Number.isFinite(raw.totalCost) || raw.totalCost < 0)) ||
      (raw.title != null && typeof raw.title !== 'string') ||
      (raw.planApproved != null && typeof raw.planApproved !== 'boolean'))
    throw new Error('Invalid run metadata');
  if (!Array.isArray(raw.workers ?? []) || !record(raw.orchestrator))
    throw new Error('Invalid run sessions');
  if (raw.budget != null && raw.budget !== 'unlimited' && !(Number.isFinite(raw.budget) && raw.budget >= 0))
    throw new Error('Invalid saved budget');
  if (raw.continuedFrom != null && (typeof raw.continuedFrom !== 'string' || !/^[\w-]{1,80}$/.test(raw.continuedFrom)))
    throw new Error('Invalid continuation source');
  if (raw.pendingPlan != null && (!record(raw.pendingPlan) || !Array.isArray(raw.pendingPlan.workers)))
    throw new Error('Invalid pending plan');

  function session(s, worker = false) {
    if (!record(s) || (Object.hasOwn(s, 'provider') && s.provider !== provider))
      throw new Error('Conflicting session provider');
    if (worker && (!present(s.name) || !/^[\w-]{1,32}$/.test(s.name) ||
        (provider === 'openai' && s.name === 'orch')))
      throw new Error('Invalid worker name');
    if (!Array.isArray(s.sessions) || !s.sessions.every(present) ||
        (s.model != null && !present(s.model)) || (s.cwd != null && !present(s.cwd)) ||
        (s.cost != null && (!Number.isFinite(s.cost) || s.cost < 0)) ||
        (s.generation != null && (!Number.isInteger(s.generation) || s.generation < 0)) ||
        (s.historyStart != null && (!Number.isSafeInteger(s.historyStart) || s.historyStart < 1 ||
          s.historyStart > s.sessions.length + 1)))
      throw new Error('Invalid session metadata');
    if (provider === 'claude' && s.sessions.some(id => /[\\/:]/.test(id)))
      throw new Error('Invalid Claude session ID');
    return { ...s, sessions: [...s.sessions], provider };
  }

  return {
    ...raw, schemaVersion: VERSION, provider,
    orchestrator: session(raw.orchestrator),
    workers: (raw.workers ?? []).map(w => session(w, true)),
    pendingPlan: raw.pendingPlan ?? null,
    planApproved: legacy || raw.planApproved === true,
  };
}

export function readManifest(dir, { resume = false } = {}) {
  const m = normalizeManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));
  if (resume && (m.orchestrator.opening || !m.orchestrator.sessions.length))
    throw new Error('Orchestrator startup was interrupted. No confirmed session to resume.');
  return m;
}

export function sessionRecord(w) {
  return {
    provider: w.provider, name: w.name, model: w.model, color: w.color, status: w.status,
    cost: w.cost, sessions: [...w.sessionIds], generation: w.generation, cwd: w.cwd,
    effort: w.effort, opening: w.opening || undefined, cleared: w.cleared || undefined,
    usageCheckpoint: w.usageCheckpoint,
    meteringGap: w.meteringGap,
    meteringPending: w.meteringPending || undefined,
    historyStart: w.historyStart,
  };
}

export function writeManifest(state, runId, totalCost) {
  const file = join(state.runDir, 'manifest.json');
  const tmp = file + '.' + process.pid + '.tmp';
  const data = {
    schemaVersion: VERSION, provider: state.provider, runId, cwd: state.cwd,
    continuedFrom: state.continuedFrom,
    title: state.title ?? null, budget: Number.isFinite(state.budget) ? state.budget : 'unlimited',
    permMode: state.permMode, totalCost,
    planApproved: state.planApproved, pendingPlan: state.pendingPlan,
    orchestrator: sessionRecord(state.orchestrator),
    workers: [...state.workers.map(sessionRecord), ...state.retired],
  };
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, file);
}
