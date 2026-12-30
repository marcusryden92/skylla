// Run-wide knobs the user can turn mid-run: budget, permission mode, a session's model.
import { MODEL_ALIASES } from '../orchestrator.js';
import { fmtBudget } from '../util/budget.js';
import { modelAlias, governedModel } from '../util/models.js';
import { state, rerender, saveManifest, sysToOrch, totalCost } from './context.js';
import { formatSpend, runSessions, spendStatus } from '../util/spend.js';
import { requestHandoff } from './workers.js';
import { orchSysPrompt, escalateOrch, retargetOrch } from './orch.js';
import { chooseCodexModel, startCodexHandoff } from './codex-controls.js';

export function setBudget(n) {
  if (state.provider === 'openai' && Number.isFinite(n)) {
    const sessions = runSessions(state);
    const error = sessions.some(w => w.meteringGap) ? 'Run usage is incomplete. Keep the budget unlimited to continue.'
      : sessions.filter(w => w.adapter).map(w => w.adapter.modelBudgetError?.(w.model, n)).find(Boolean);
    if (error) {
      state.orchestrator?.pushLine('[skylla] ' + error);
      return rerender();
    }
  }
  const old = state.budget;
  state.budget = Number.isFinite(n) ? Math.max(0, Math.round(n * 100) / 100) : Infinity;
  state.perWorkerBudget = state.budget / 2;
  const o = state.orchestrator;
  if (o) {
    o.systemPrompt = orchSysPrompt(o.model); // caps line for the next launch
    o.pushLine(`[skylla] budget ${fmtBudget(old)} -> ${fmtBudget(state.budget)} (spent ${formatSpend(spendStatus(runSessions(state)), state.provider)})`);
    if (state.provider === 'claude' && state.budget > old && !state.launcher)
      sysToOrch(Number.isFinite(state.budget)
        ? `The user raised the global budget to $${state.budget} (per-worker $${state.perWorkerBudget}; spent so far $${totalCost().toFixed(2)}). Spawns are possible again - re-emit any rejected @@SPAWN that is still needed.`
        : `The user removed the budget cap: there is no global or per-worker budget limit now (spent so far $${totalCost().toFixed(2)}). Spawns are possible again - re-emit any rejected @@SPAWN that is still needed.`);
  }
  saveManifest();
}

// One mode for the whole run: live sessions switch now, later launches inherit it.
export function setPermMode(mode) {
  const sessions = [state.orchestrator, ...state.workers].filter(Boolean);
  if (sessions.some(w => !w.adapter.capabilities.mode || !w.adapter.modes.includes(mode) || (w.active && !w.ready))) {
    state.orchestrator?.pushLine('[skylla] cannot change permission mode for this run. Current policy retained.');
    return rerender();
  }
  state.permMode = mode;
  for (const w of [state.orchestrator, ...state.workers]) w?.setPermissionMode(mode);
  state.orchestrator?.pushLine(`[skylla] permission mode: ${mode}`);
  saveManifest();
}

// /model X: switch the live session, conversation kept.
// fresh (/handoff X): handoff to a new session on X - cheaper on a big context.
export function swapModel(target, alias, { fresh = false } = {}) {
  if (!target) return;
  if (target.provider === 'openai') {
    const model = chooseCodexModel(alias, target);
    if (model?.id === target.model && !fresh) {
      target.pushLine(`[skylla] already on ${model.id}`);
      return rerender();
    }
    return startCodexHandoff(target, `User requested ${alias}.`, alias);
  }
  if (!Object.hasOwn(MODEL_ALIASES, alias)) {
    target.pushLine(`[skylla] unknown model "${alias}" - use haiku | sonnet | opus | fable`);
    return rerender();
  }
  const gov = governedModel(alias, state.planUsage);
  if (gov !== alias) // user commands are warned, not overridden - the human outranks the governor
    target.pushLine(`[skylla] heads-up: plan usage is high (governor would pick ${gov}); proceeding with ${alias}`);
  if (modelAlias(target.model) === alias && !fresh) {
    target.pushLine(`[skylla] already on ${alias}`);
    return rerender();
  }
  if (target === state.orchestrator) {
    if (fresh) return escalateOrch(`user requested ${alias}`, alias);
    retargetOrch(alias);
    target.systemPrompt = orchSysPrompt(MODEL_ALIASES[alias]); // truthful "running as" on the next launch
  }
  if (!fresh) {
    target.pushLine(`[skylla] switching to ${alias}, keeping the conversation`);
    target.setModel(MODEL_ALIASES[alias]);
    saveManifest();
    return rerender();
  }
  if (!target.active) { // session not live: just retarget the next generation
    target.model = MODEL_ALIASES[alias];
    target.pushLine(`[skylla] model set to ${alias} for next start`);
    return rerender();
  }
  target.swapTo = alias;
  target.pushLine(`[skylla] swapping to ${alias} via handoff`);
  requestHandoff(target);
}
