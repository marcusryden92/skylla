// Starting and resuming runs: from the command line, the start screen, or "open folder".
import { readManifest, normalizeManifest } from '../manifest.js';
import { getProvider } from '../providers/index.js';
import { join } from 'node:path';
import { MODEL_ALIASES } from '../orchestrator.js';
import { normDir } from '../trust.js';
import { listRuns, newRunId } from '../runs.js';
import { parseBudget } from '../util/budget.js';
import { ORCH_LADDER, modelAlias } from '../util/models.js';
import { pidAlive, readJson } from '../util/sys.js';
import { state, ctx, rerender, loadLayout, prepareRunDir, totalCost, restoreSpend } from './context.js';
import { startMonitors } from './monitors.js';
import { newWorker, wireWorker } from './workers.js';
import { currentOrchModel, buildOrchestrator, startOrchestrator } from './orch.js';

// Start screen / Open Folder "this window": tear down whatever runs here, then
// either start a new run (model of choice) or resume one, in any folder.
//   action 'new'    -> fresh run, orchestrator on `model` (haiku|sonnet|opus|fable|auto), optional first task
//   action 'resume' -> run `runId` in that folder, or its latest when omitted
// budget: cap for this run; on resume it only overrides the saved one when given
export function startFromLauncher({ dir, model, effort, mode, budget: pickBudget, action = 'new', runId: pickRun, task: firstTask } = {}) {
  const nextCwd = normDir(dir || state.cwd);
  let manifest = null, resumeId = null;
  if (action === 'resume') {
    const runsDir = join(nextCwd, '.skylla', 'runs');
    const runs = listRuns(runsDir).map(r => r.id);
    if (pickRun && !runs.includes(pickRun)) return { ok: false, text: 'run not found in this folder' };
    resumeId = pickRun || runs[0]; // default: most recently active
    if (!resumeId) return { ok: false, text: 'no runs to resume in this folder' };
    try { manifest = readManifest(join(runsDir, resumeId), { resume: true }); }
    catch (e) { return { ok: false, text: `Cannot resume ${resumeId}: ${e.message}` }; }
  }

  for (const w of [state.orchestrator, ...state.workers]) { w?.removeAllListeners(); w?.kill(); }
  state.workers = [];
  state.retired = [];
  state.orchestrator = null;
  state.done = false;
  state.pendingPlan = null;
  state.planApproved = false;
  state.shellLog = [];
  state.title = null;
  state.cwd = nextCwd;
  state.provider = manifest?.provider ?? 'claude';
  ctx.writeInstanceReg();
  loadLayout();
  if (mode) state.permMode = mode; // explicit start-screen pick; set before sessions launch

  if (manifest) {
    ctx.runId = resumeId;
    if (pickBudget != null) state.budget = pickBudget;
    else if (!ctx.cli.budgetFromArgs) state.budget = parseBudget(manifest.budget) ?? state.budget;
    state.perWorkerBudget = state.budget / 2;
  } else {
    if (model) { ctx.orchModel = model; ctx.orchRung = 0; }
    if (pickBudget != null) { state.budget = pickBudget; state.perWorkerBudget = pickBudget / 2; }
    ctx.runId = newRunId();
  }
  state.runDir = join(state.cwd, '.skylla', 'runs', ctx.runId);
  ctx.writeInstanceReg(); // re-register with the run this window now owns
  prepareRunDir();
  state.launcher = false;
  if (manifest) {
    resumeRun(manifest, { keepMode: !!mode });
  } else {
    ctx.weeklyCounted = 0; // new run starts from zero spend
    ctx.task = firstTask?.trim() || null;
    startOrchestrator(effort);
  }
  startMonitors();
  rerender();
  return { ok: true };
}

// a session host that outlived the previous skylla: its meta file, if the host pid is alive
function liveHost(name) {
  if (ctx.cli.directMode || !getProvider(state.provider).capabilities.attach) return null;
  const meta = readJson(join(state.runDir, 'hosts', `${name}.meta.json`));
  return meta && (meta.provider ?? 'claude') === state.provider && pidAlive(meta.pid) ? meta : null;
}

export function resumeRun(m, { keepMode = false } = {}) {
  m = normalizeManifest(m);
  state.provider = m.provider;
  state.pendingPlan = m.pendingPlan;
  state.planApproved = m.planApproved;
  state.title = m.title ?? null;
  if (!ctx.cli.permModeFromArgs && !keepMode && m.permMode) state.permMode = m.permMode;
  // restore the auto-ladder rung from the model the orchestrator had reached
  if (ctx.orchModel === 'auto' && m.orchestrator?.model) {
    const rung = ORCH_LADDER.indexOf(modelAlias(m.orchestrator.model));
    if (rung >= 0) ctx.orchRung = rung;
  }
  // reattach workers idle: their sessions remember everything, but the
  // orchestrator decides who actually continues (no uncontrolled restart burst)
  for (const mw of m.workers ?? []) {
    if (mw.retired) { state.retired.push(mw); continue; } // keep cost, no panel
    const w = newWorker({ name: mw.name, model: mw.model, cwd: mw.cwd ?? state.cwd, color: mw.color });
    w.effort = mw.effort;
    w.cleared = !!mw.cleared;
    restoreSpend(w, mw);
    w.generation = mw.generation ?? 1;
    w.sessionIds = mw.sessions ?? [];
    wireWorker(w);
    state.workers.push(w);
    if (mw.opening || !w.sessionIds.length) {
      w.opening = true;
      w.status = 'error';
      w.pushLine('[skylla] worker startup was interrupted. Retire it or start fresh with /clear.');
      continue;
    }
    const live = liveHost(w.name);
    try { if (live) w.attach(live); else w.resume(); }
    catch (e) { w.status = 'error'; w.pushLine(`[skylla] resume failed: ${e.message}`); }
  }
  const o = buildOrchestrator(m.orchestrator?.model ?? (MODEL_ALIASES[currentOrchModel()] ?? currentOrchModel()));
  restoreSpend(o, m.orchestrator);
  o.sessionIds = m.orchestrator?.sessions ?? [];
  o.effort = m.orchestrator?.effort;
  o.cleared = !!m.orchestrator?.cleared;
  o.generation = m.orchestrator.generation ?? o.sessionIds.length;
  ctx.weeklyCounted = totalCost(); // rehydrated spend is already in the weekly tally
  const liveOrch = o.sessionIds.length && liveHost(o.name);
  if (liveOrch) {
    o.attach(liveOrch); // still running warm in its host: nothing to replay
  } else if (o.cleared) {
    o.resume(); // an empty orchestrator waits for user input, even after a restart
  } else if (o.sessionIds.length) {
    o.resume('[system] skylla was restarted and this run resumed. Workers are reattached but idle; any that died mid-task did not finish. Re-sync: review state, @@SEND continuation prompts to workers that should proceed, respawn from handoffs if a session is broken, or wrap up.');
  } else {
    startOrchestrator();
  }
}
