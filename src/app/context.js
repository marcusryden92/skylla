// What every part of a running skylla shares: `state` (what the UIs render) and
// `ctx` (run-wide settings and UI hooks that are not shown), plus the few
// helpers nearly every module needs.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addWeeklySpend } from '../util/weekly.js';
import { writeGuards } from '../util/guards.js';

export const state = {};
export const ctx = {};

// cli: parsed flags. The rest is what startup resolved: which run, its budget
// (a resumed run's saved one unless --budget was given), start screen or not.
export function initContext(cli, { runId, runDir, budget, startIdle, entry }) {
  Object.assign(state, {
    cwd: cli.cwd, runDir,
    permMode: cli.permMode,
    launcher: startIdle, // true = start screen shown, no sessions running
    budgetFromArgs: cli.budgetFromArgs, // --budget given: the start screen prefills it over the remembered value
    orchestrator: null,
    workers: [],
    retired: [],   // killed workers: panel removed, cost + manifest record kept
    budget,
    maxWorkers: 18,
    perWorkerBudget: budget / 2,
    recycleAtPct: cli.recycleAt,
    done: false,
    weekUsd: 0,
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
  ctx.guardsFile = writeGuards(state.runDir);
}

export const totalCost = () =>
  state.workers.reduce((s, w) => s + w.cost, 0) +
  state.retired.reduce((s, r) => s + (r.cost ?? 0), 0) +
  (state.orchestrator?.cost ?? 0);

// 'orch' or a worker's name -> that session
export const sessionByName = name => (name === 'orch' ? state.orchestrator : state.workers.find(x => x.name === name));

// feed enforcement feedback back to the orchestrator
export function sysToOrch(text) {
  state.orchestrator?.send(`[system] ${text}`);
}

// weekly usage tally (API-equivalent $, persisted across runs: util/weekly.js)
function bumpWeekly(total) {
  const delta = total - ctx.weeklyCounted;
  ctx.weeklyCounted = total;
  state.weekUsd = addWeeklySpend(delta);
}

export function saveManifest() {
  if (state.launcher) return; // nothing started yet: don't create an empty "run"
  bumpWeekly(totalCost());
  writeFileSync(join(state.runDir, 'manifest.json'), JSON.stringify({
    runId: ctx.runId, cwd: state.cwd, title: state.title ?? null, budget: Number.isFinite(state.budget) ? state.budget : 'unlimited', permMode: state.permMode, totalCost: totalCost(),
    orchestrator: state.orchestrator && {
      sessions: state.orchestrator.sessionIds, model: state.orchestrator.model, cost: state.orchestrator.cost, effort: state.orchestrator.effort,
    },
    workers: [
      ...state.workers.map(w => ({
        name: w.name, model: w.model, color: w.color, status: w.status, effort: w.effort,
        cost: w.cost, sessions: w.sessionIds, generation: w.generation, cwd: w.cwd,
      })),
      ...state.retired,
    ],
  }, null, 2));
}
