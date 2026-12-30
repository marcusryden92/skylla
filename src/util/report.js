// Run report card: receipts for what each worker cost vs delivered.
import { fmtBudget } from './budget.js';
import { formatSpend, runSessions, spendStatus } from './spend.js';
import { estimateSource } from '../providers/openai/usage.js';

// Markdown for <runDir>/report.md. total = the run's total cost so far.
export function buildReport({ runId, state, summary }) {
  const mins = ((Date.now() - state.startedAt) / 60_000).toFixed(1);
  const rows = [...state.workers, ...state.retired]
    .map(w => `| ${w.name} | ${w.model} | ${w.generation ?? '-'} | ${formatSpend(spendStatus([w]), state.provider)} | ${w.status} |`);
  return [
    `# skylla run report`, ``,
    `- run: ${runId}`,
    `- provider: ${state.provider ?? 'claude'}`,
    `- duration: ${mins} min`,
    `- total: ${formatSpend(spendStatus(runSessions(state)), state.provider)} (budget ${fmtBudget(state.budget)})`,
    `- orchestrator: ${state.orchestrator?.model ?? '?'} · ${formatSpend(spendStatus([state.orchestrator].filter(Boolean)), state.provider)} · ${state.orchestrator?.generation ?? 1} gen(s)`,
    ...(state.provider === 'openai' ? [`- estimate rates: [OpenAI Standard API pricing](${estimateSource.url}), checked ${estimateSource.date}`] : []),
    ``,
    ...(summary ? [`## Summary`, summary, ``] : []),
    `## Workers`, `| name | model | gens | cost | status |`, `|---|---|---|---|---|`,
    ...rows, ``,
  ].join('\n');
}
