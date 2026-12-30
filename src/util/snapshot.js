// The JSON the dashboard receives on every state change: the whole run, each
// session trimmed to what a panel shows.
import { resolvePricing, multiplier } from '../pricing.js';
import { askQuestions, summarizeInput } from './stream.js';
import { formatSpend, runSessions, spendStatus } from './spend.js';
import { estimateSource } from '../providers/openai/usage.js';
import { getProvider, selectableProviders } from '../providers/index.js';

// the pending prompt, as readable text (the command, path, url...) rather than a JSON
// dump; a question carries its options so the tile can render buttons
function serializePerm(r, more, cwd) {
  if (r.tool === 'AskUserQuestion') {
    const questions = askQuestions(r.input);
    if (r.rpcId != null) questions.forEach((q, i) => { q.id = r.input.questions[i].id; });
    return { id: r.id, tool: r.tool, detail: questions.map(q => q.question).join(' / ').slice(0, 300), questions, more };
  }
  return { id: r.id, tool: r.tool, detail: r.detail ?? summarizeInput(r.input, cwd, 400), more };
}

export function serializeWorker(w) {
  if (!w) return null;
  return {
    name: w.name,
    provider: w.provider ?? 'claude',
    model: w.model,
    color: w.color,
    status: w.status,
    stalled: !!w.stallFlagged,
    cost: w.cost,
    spendLabel: formatSpend(spendStatus([w]), w.provider),
    contextPct: w.contextPct,
    burn: w.burnPerMin,
    generation: w.generation,
    sessions: w.sessionIds ?? [],
    effort: w.effort ?? null,
    perm: w.permRequests?.[0] ? serializePerm(w.permRequests[0], w.permRequests.length - 1, w.cwd) : null,
    lines: w.progress ? [...w.lines.slice(-299), w.progress.text] : w.lines.slice(-300),
    label: (w.provider !== 'openai' ? resolvePricing(w.model)?.label : null) ?? w.model ?? '?',
    mult: w.provider === 'openai' ? null : multiplier(w.model),
    mode: w.effectiveMode ?? null,
    wantMode: w.permissionMode ?? null,
    controls: {
      mode: !!w.adapter?.capabilities.mode && !!w.ready,
      model: w.provider === 'openai' ? (w.ready ? 'handoff' : null) : 'live',
      effort: !!w.adapter?.capabilities.effort && !!w.ready,
      compact: !!w.session?.compact && !!w.ready,
    },
  };
}

export function snapshot(state) {
  const spend = spendStatus(runSessions(state));
  const provider = state.provider ?? 'claude';
  const adapter = getProvider(provider);
  const models = state.orchestrator?.session?.models ?? [];
  return {
    provider,
    providers: selectableProviders(),
    launcherDefaults: state.launcher ? state.launcherDefaults : undefined,
    controls: {
      modes: adapter.modes ?? [],
      mode: !!adapter.capabilities?.mode,
      restart: !!adapter.capabilities?.attach,
      shell: provider === 'claude' || (!state.launcher && state.permMode === 'bypassPermissions'),
      upload: provider === 'claude' && !state.launcher,
      coldResume: !!adapter.capabilities?.coldResume,
    },
    catalog: provider === 'openai' ? models.map(({ id, label, efforts, isDefault }) => ({ id, label, efforts, isDefault }))
      : Object.keys(adapter.models ?? {}).map(id => ({ id, label: id, efforts: adapter.efforts })),
    orchestrator: serializeWorker(state.orchestrator),
    workers: state.workers.map(serializeWorker),
    budget: Number.isFinite(state.budget) ? state.budget : null, // null = unlimited
    weekUsd: state.weekUsd,
    weekIncomplete: !!state.weekIncomplete,
    totalCost: spend.cost,
    spendLabel: formatSpend(spend, state.provider),
    estimateSource: state.provider === 'openai' ? estimateSource : null,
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
