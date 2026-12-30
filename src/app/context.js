// What every part of a running skylla shares: `state` (what the UIs render) and
// `ctx` (run-wide settings and UI hooks that are not shown), plus the few
// helpers nearly every module needs.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWeeklySpend, recordWeeklySpend } from '../util/weekly.js';
import { writeManifest } from '../manifest.js';
import { writeGuards } from '../util/guards.js';
import { runSessions, spendStatus } from '../util/spend.js';
import { getProvider } from '../providers/index.js';

export const state = {};
export const ctx = {};

// cli: parsed flags. The rest is what startup resolved: which run, its budget
// (a resumed run's saved one unless --budget was given), start screen or not.
export function initContext(cli, { runId, runDir, budget, startIdle, entry, provider = 'claude' }) {
  const weekly = readWeeklySpend();
  Object.assign(state, {
    cwd: cli.cwd, runDir, provider, continuedFrom: undefined,
    permMode: cli.permMode,
    launcher: startIdle, // true = start screen shown, no sessions running
    budgetFromArgs: cli.budgetFromArgs, // --budget given: the start screen prefills it over the remembered value
    launcherDefaults: { provider: cli.provider, model: cli.orchModelFromArgs ? cli.orchModel : null,
      effort: cli.effort ?? null, mode: cli.permModeFromArgs ? cli.permMode : null },
    orchestrator: null,
    workers: [],
    retired: [],   // killed workers: panel removed, cost + manifest record kept
    budget,
    maxWorkers: 18,
    perWorkerBudget: budget / 2,
    recycleAtPct: cli.recycleAt,
    done: false,
    weekUsd: weekly.usd,
    weekIncomplete: !!weekly.incomplete,
    planUsage: null,
    layout: null,
    shellLog: [],        // chronological Bash commands + output across all sessions
    pendingPlan: null,   // last @@PLAN from the orchestrator, awaiting user approval
    planApproved: false, // spend gate: spawns are code-blocked until true
    startedAt: Date.now(),
  });
  Object.assign(ctx, {
    cli,   // flags as given; read-only after startup
    entry, // path of src/index.js: /restart and new windows re-spawn it
    runId,
    // these can change after launch: the start screen and slash commands repoint them
    task: cli.task,
    orchModel: cli.orchModel, // 'auto' or a pinned alias
    orchRung: 0,              // position on ORCH_LADDER while orchModel is 'auto'
    providerModels: null,
    guardsFile: undefined,    // worker deny rules for the current run
    weeklyCounted: 0,         // run total already counted into the week
    // UI hooks, replaced by whichever UI starts
    rerender: () => {},
    writeInstanceReg: () => {}, // no-op in TUI mode
    requestRemote: () => ({ ok: false, text: 'remote is only available in the dashboard (web) mode' }),
    requestRestart: () => state.orchestrator?.pushLine('[skylla] /restart is a dashboard feature (sessions survive it thanks to their hosts)'),
  });
  loadLayout();
}

// stable reference for event listeners and timers; the UI behind it is set later
export const rerender = () => ctx.rerender();

export const layoutFile = () => join(state.cwd, '.skylla', 'layout.json');
export function loadLayout() {
  state.layout = null;
  try { state.layout = JSON.parse(readFileSync(layoutFile(), 'utf8')); } catch { /* none yet */ }
}

// run dir skeleton + mechanical guards for workers: destructive git ops are denied in code, not prompts
export function prepareRunDir() {
  mkdirSync(join(state.runDir, 'handoffs'), { recursive: true });
  mkdirSync(join(state.runDir, 'hosts'), { recursive: true });
  ctx.guardsFile = state.provider === 'claude' ? writeGuards(state.runDir) : undefined;
}

export const totalCost = () => spendStatus(runSessions(state)).cost;

export function checkOpenAiTurn(w, model, budget = state.budget) {
  if (state.provider !== 'openai' || !Number.isFinite(budget)) return;
  const modelError = getProvider(state.provider).modelBudgetError(model, budget);
  if (modelError) return modelError;
  if (runSessions(state).some(s => s.meteringGap))
    return 'New Codex turns paused because run usage is incomplete. Set /budget unlimited to continue.';
  if (totalCost() >= budget) return 'Global Codex estimate cap reached. Raise the budget to continue.';
  if (w && w !== state.orchestrator && w.cost >= budget / 2)
    return 'Worker Codex estimate cap reached. Raise the budget to continue.';
}

export function restoreSpend(w, record) {
  w.cost = record.cost ?? 0;
  w.usageCheckpoint = record.usageCheckpoint;
  w.historyStart = record.historyStart;
  w.meteringGap = record.meteringGap ??
    (record.meteringPending ? 'A prior Codex turn ended without a confirmed usage boundary.' : undefined);
}

// 'orch' or a worker's name -> that session
export const sessionByName = name => (name === 'orch' ? state.orchestrator : state.workers.find(x => x.name === name));

// feed enforcement feedback back to the orchestrator
export function sysToOrch(text) {
  state.orchestrator?.send(`[system] ${text}`);
}

export function rejectDirective(text) {
  if (state.provider === 'claude') return sysToOrch(text);
  state.orchestrator?.pushLine('[skylla] ' + text);
  rerender();
}

// weekly usage tally (API-equivalent $, persisted across runs: util/weekly.js)
function bumpWeekly(total) {
  const incomplete = runSessions(state).some(s => s.meteringGap);
  const weekly = recordWeeklySpend(state.runDir, total, ctx.weeklyCounted, incomplete);
  ctx.weeklyCounted = total;
  state.weekUsd = weekly.usd;
  state.weekIncomplete = !!weekly.incomplete;
}

export function saveManifest() {
  if (state.launcher || !state.orchestrator) return;
  const total = totalCost();
  bumpWeekly(total);
  writeManifest(state, ctx.runId, total);
}
