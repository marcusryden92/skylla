// The JSON the dashboard receives on every state change: the whole run, each
// session trimmed to what a panel shows.
import { resolvePricing, multiplier } from '../pricing.js';

export function serializeWorker(w) {
  if (!w) return null;
  return {
    name: w.name,
    model: w.model,
    color: w.color,
    status: w.status,
    stalled: !!w.stallFlagged,
    cost: w.cost,
    contextPct: w.contextPct,
    burn: w.burnPerMin,
    generation: w.generation,
    sessions: w.sessionIds ?? [],
    effort: w.effort ?? null,
    perm: w.permRequests?.[0]
      ? { tool: w.permRequests[0].tool, detail: JSON.stringify(w.permRequests[0].input ?? {}).slice(0, 160), more: w.permRequests.length - 1 }
      : null,
    lines: w.lines.slice(-300), // broadcast tail only; deep history comes from /lines on demand
    label: resolvePricing(w.model)?.label ?? w.model ?? '?',
    mult: multiplier(w.model),
    mode: w.effectiveMode ?? null,
    wantMode: w.permissionMode ?? null,
  };
}

export function snapshot(state) {
  return {
    orchestrator: serializeWorker(state.orchestrator),
    workers: state.workers.map(serializeWorker),
    budget: Number.isFinite(state.budget) ? state.budget : null, // null = unlimited
    weekUsd: state.weekUsd,
    done: state.done,
    maxWorkers: state.maxWorkers,
    cwd: state.cwd,
    permMode: state.permMode ?? 'acceptEdits',
    launcher: !!state.launcher,
    budgetFromArgs: !!state.budgetFromArgs,
    layout: state.layout ?? null,
    planUsage: state.planUsage ?? null,
    pendingPlan: state.pendingPlan ?? null,
    planApproved: !!state.planApproved,
    shellLog: (state.shellLog ?? []).slice(-100),
    remoteUrl: state.remoteUrl ?? null,
  };
}
