// Run report card: receipts for what each worker cost vs delivered.
import { fmtBudget } from './budget.js';

// Markdown for <runDir>/report.md. total = the run's total cost so far.
export function buildReport({ runId, state, total, summary }) {
  const mins = ((Date.now() - state.startedAt) / 60_000).toFixed(1);
  const rows = [...state.workers, ...state.retired]
    .map(w => `| ${w.name} | ${w.model} | ${w.generation ?? '-'} | $${(w.cost ?? 0).toFixed(2)} | ${w.status} |`);
  return [
    `# skylla run report`, ``,
    `- run: ${runId}`,
    `- provider: ${state.provider ?? 'claude'}`,
    `- duration: ${mins} min`,
    `- total: ${total.toFixed(2)}eq (budget ${fmtBudget(state.budget)})`,
    `- orchestrator: ${state.orchestrator?.model ?? '?'} · $${(state.orchestrator?.cost ?? 0).toFixed(2)} · ${state.orchestrator?.generation ?? 1} gen(s)`,
    ``,
    ...(summary ? [`## Summary`, summary, ``] : []),
    `## Workers`, `| name | model | gens | cost | status |`, `|---|---|---|---|---|`,
    ...rows, ``,
  ].join('\n');
}
