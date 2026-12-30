// Starting and resuming runs: from the command line, the start screen, or "open folder".
import { readManifest, normalizeManifest } from '../manifest.js';
import { getProvider } from '../providers/index.js';
import { join } from 'node:path';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { MODEL_ALIASES } from '../orchestrator.js';
import { normDir } from '../trust.js';
import { listRuns, newRunId } from '../runs.js';
import { parseBudget } from '../util/budget.js';
import { ORCH_LADDER, modelAlias } from '../util/models.js';
import { pidAlive, readJson } from '../util/sys.js';
import { treeDir } from '../util/git.js';
import { state, ctx, rerender, loadLayout, prepareRunDir, totalCost, restoreSpend, saveManifest } from './context.js';
import { startMonitors } from './monitors.js';
import { readRecovery } from '../providers/openai/recovery.js';
import { claimCodexRun } from '../providers/openai/owner.js';
import { newWorker, wireWorker } from './workers.js';
import { currentOrchModel, buildOrchestrator, startOrchestrator } from './orch.js';
import { providerAuth } from './provider-auth.js';

// A saved manifest must never grant command execution on its own.
export const savedCodexMode = manifest => manifest?.permMode === 'bypassPermissions'
  ? 'acceptEdits' : manifest?.permMode ?? 'acceptEdits';

// Start screen / Open Folder "this window": tear down whatever runs here, then
// either start a new run (model of choice) or resume one, in any folder.
//   action 'new'    -> fresh run, orchestrator on `model` (haiku|sonnet|opus|fable|auto), optional first task
//   action 'resume' -> run `runId` in that folder, or its latest when omitted
// budget: cap for this run; on resume it only overrides the saved one when given
export function startFromLauncher({ dir, provider, model, effort, mode, budget: pickBudget, action = 'new', runId: pickRun, task: firstTask, continuedFrom } = {}) {
  if (ctx.switchingRun) return { ok: false, text: 'A run switch is already in progress.' };
  const nextCwd = normDir(dir || state.cwd);
  if (!statSync(nextCwd, { throwIfNoEntry: false })?.isDirectory()) return { ok: false, text: 'Choose an existing folder.' };
  let manifest = null, resumeId = null;
  if (action === 'resume') {
    try { ({ manifest, id: resumeId } = findSavedRun(nextCwd, pickRun)); }
    catch (e) { return { ok: false, text: e.message }; }
  }
  if (provider && manifest && provider !== manifest.provider)
    return { ok: false, text: `This run belongs to ${manifest.provider}. Resume with its saved provider.` };
  provider ??= manifest?.provider ?? ctx.cli.provider ?? 'claude';
  try { if (provider === 'claude') validateClaudeLaunch({ model, effort, mode, saved: manifest }); else getProvider(provider); }
  catch (e) { return { ok: false, text: e.message }; }

  const resolvedId = resumeId ?? newRunId();
  const nextRunDir = join(nextCwd, '.skylla', 'runs', resolvedId);
  const switchRun = (lease = null, models = null) => {
    ctx.codexLease = lease;
    return activateRun({ nextCwd, nextRunDir, resolvedId, manifest, mode, model, effort, pickBudget, firstTask, provider, models, continuedFrom });
  };
  if (state.provider === 'openai' || provider === 'openai') {
    return (async () => {
      ctx.switchingRun = true;
      let lease;
      try {
        let models = null;
        if (provider === 'openai') {
          mode ??= savedCodexMode(manifest);
          if (!manifest && existsSync(nextRunDir)) throw new Error('A run already uses this ID. Retry to start a new run.');
          const launch = await validateCodexLaunch({
            cwd: nextCwd, model: manifest?.orchestrator.model ?? model ?? 'auto',
            effort: manifest?.orchestrator.effort ?? effort, mode,
            budget: pickBudget ?? parseBudget(manifest?.budget) ?? ctx.cli.budget,
            recovery: !!manifest,
          });
          models = launch.models;
          if (!manifest) {
            model = launch.model;
            pickBudget ??= ctx.cli.budget;
          }
          lease = await claimCodexRun(nextRunDir);
          if (manifest) manifest = readManifest(nextRunDir, { resume: true });
        }
        if (continuedFrom) {
          const error = continuationError(continuedFrom);
          if (error) throw new Error(error);
          saveManifest();
          if (state.provider === 'claude') await stopSessions([state.orchestrator, ...state.workers]);
        }
        await closeCodexRun();
        return switchRun(lease, models);
      } catch (e) {
        if (ctx.codexLease !== lease) lease?.close();
        return { ok: false, text: e.message };
      } finally { ctx.switchingRun = false; }
    })();
  }
  return switchRun();
}

function continuationError(sourceId) {
  if (state.launcher || sourceId !== ctx.runId || !state.orchestrator?.sessionIds.length)
    return 'The source run changed or has no confirmed session.';
  if ([state.orchestrator, ...state.workers].some(w => w.active &&
      (!w.ready || w.status === 'running' || w.permRequests.length || w.handoffFile || w.pendingSends.length)))
    return 'Finish or stop active turns and clear requests before switching providers.';
  if (Number.isFinite(state.budget)) {
    if ([state.orchestrator, ...state.workers, ...state.retired].some(w => w.meteringGap || w.meteringPending))
      return 'Usage is incomplete. Set an unlimited budget before switching providers.';
    if (totalCost() >= state.budget) return 'The run budget is exhausted. Increase it before switching providers.';
  }
}

const continuationBudget = () => Number.isFinite(state.budget) ? Math.max(0, state.budget - totalCost()) : null;

export function providerContinuation() {
  const error = continuationError(ctx.runId);
  if (error) return { ok: false, text: error };
  const o = state.orchestrator;
  const recent = o.lastReply?.split('\n').filter(line => !/^\s*@@[A-Z]+\b/.test(line)).join('\n').trim();
  const plan = typeof state.pendingPlan?.summary === 'string' ? state.pendingPlan.summary.slice(0, 1000) : '';
  const workers = state.workers.map(w => `${w.name} (${w.status})`).join(', ');
  const draft = [
    !o.cleared && state.title && `Goal: ${state.title}`,
    plan && `Most recent plan: ${plan}`,
    recent && `Last orchestrator reply:\n${recent}`,
    workers && `Workers in the original run: ${workers}. Review existing worktrees before assigning new work.`,
  ].filter(Boolean).join('\n\n');
  return { ok: true, sourceId: ctx.runId, provider: state.provider === 'claude' ? 'openai' : 'claude', budget: continuationBudget(), draft };
}

export async function continueWithProvider({ sourceId, provider, model, handoff }) {
  if (typeof handoff !== 'string' || !handoff.trim() || Buffer.byteLength(handoff) > 24_000)
    return { ok: false, text: 'Enter a handoff summary of up to 24,000 bytes.' };
  if (ctx.switchingRun) return { ok: false, text: 'A run switch is already in progress.' };
  let error = continuationError(sourceId);
  if (error) return { ok: false, text: error };
  if (provider === state.provider || !['claude', 'openai'].includes(provider))
    return { ok: false, text: 'Choose a different provider.' };
  const auth = await providerAuth(provider);
  if (auth.status !== 'signed-in') return { ok: false, signIn: provider, text: 'Sign in to the destination provider to continue.' };
  error = continuationError(sourceId);
  if (error) return { ok: false, text: error };
  const task = 'Continue the work described in the user-approved handoff below. Check the workspace before repeating actions. ' +
    'This is a new Skylla run with no preapproved plan or active workers.\n\n' + handoff.trim();
  return startFromLauncher({ dir: state.cwd, provider, model, mode: 'manual', budget: continuationBudget() ?? Infinity,
    task, continuedFrom: sourceId });
}

export function findSavedRun(cwd, pickRun) {
  const runsDir = join(cwd, '.skylla', 'runs');
  const runs = listRuns(runsDir).map(r => r.id);
  if (pickRun && !runs.includes(pickRun)) throw new Error('Run not found in this folder.');
  const id = pickRun || runs[0];
  if (!id) throw new Error('No runs to resume in this folder.');
  return { id, manifest: readManifest(join(runsDir, id), { resume: true }) };
}

function validateClaudeLaunch({ model, effort, mode, saved }) {
  const adapter = getProvider('claude');
  if (!adapter.available()) throw new Error('Install Claude Code and sign in before starting a Claude run.');
  if (!saved && model && model !== 'auto' && !Object.hasOwn(adapter.models, model) && !Object.values(adapter.models).includes(model))
    throw new Error(`Unavailable Claude model "${model}".`);
  if (mode && !adapter.modes.includes(mode)) throw new Error(`Unsupported Claude permission mode "${mode}".`);
  if (!saved && effort && !adapter.efforts.includes(effort)) throw new Error(`Unsupported Claude reasoning effort "${effort}".`);
}

export async function validateWindowLaunch({ dir, provider, model, effort, mode, budget, saved }) {
  if (provider === 'claude') return validateClaudeLaunch({ model, effort, mode, saved });
  if (provider !== 'openai') throw new Error(`Unknown provider: ${provider}`);
  return validateCodexLaunch({
    cwd: dir, model: saved?.manifest.orchestrator.model ?? model ?? 'auto',
    effort: saved?.manifest.orchestrator.effort ?? effort, mode: mode ?? savedCodexMode(saved?.manifest),
    budget: budget ?? parseBudget(saved?.manifest.budget) ?? ctx.cli.budget,
    recovery: !!saved,
  });
}

export async function validateCodexLaunch({ cwd, model, effort, mode, budget, recovery }) {
  if (!recovery && process.env.SKYLLA_DISABLE_OPENAI === '1')
    throw new Error('New Codex runs are paused by SKYLLA_DISABLE_OPENAI.');
  const adapter = getProvider('openai');
  if (!adapter.modes.includes(mode)) throw new Error('Codex supports --mode bypass-edits (also called ask), manual or bypass.');
  if (!adapter.available()) throw new Error('Install Codex CLI and run codex login to sign in with ChatGPT.');
  const models = await adapter.discover(cwd, mode);
  const choice = model === 'auto' ? models.find(m => m.isDefault) : models.find(m => m.id === model);
  if (!choice) throw new Error(`Codex model "${model}" is unavailable for this account.`);
  if (effort && !choice.efforts.includes(effort)) throw new Error(`Unsupported Codex reasoning effort "${effort}" for "${choice.id}".`);
  const error = !recovery && adapter.modelBudgetError(choice.id, budget);
  if (error) throw new Error(error);
  return { model: choice.id, models };
}

function activateRun({ nextCwd, nextRunDir, resolvedId, manifest, mode, model, effort, pickBudget, firstTask, provider, models, continuedFrom }) {
  for (const w of [state.orchestrator, ...state.workers]) { w?.removeAllListeners(); w?.kill(); }
  state.workers = [];
  state.retired = [];
  state.orchestrator = null;
  state.done = false;
  state.pendingPlan = null;
  state.planApproved = false;
  state.shellLog = [];
  state.title = continuedFrom ? state.title : null;
  state.continuedFrom = manifest?.continuedFrom ?? continuedFrom;
  state.cwd = nextCwd;
  if (state.provider === 'openai' && provider !== 'openai' && !mode) state.permMode = 'acceptEdits';
  state.provider = provider;
  ctx.providerModels = models;
  ctx.writeInstanceReg();
  loadLayout();
  if (mode) state.permMode = mode; // explicit start-screen pick; set before sessions launch

  ctx.runId = resolvedId;
  if (manifest) {
    if (pickBudget != null) state.budget = pickBudget;
    else if (!ctx.cli.budgetFromArgs) state.budget = parseBudget(manifest.budget) ?? state.budget;
    state.perWorkerBudget = state.budget / 2;
  } else {
    ctx.orchModel = model ?? ctx.cli.orchModel;
    ctx.orchRung = 0;
    if (pickBudget != null) { state.budget = pickBudget; state.perWorkerBudget = pickBudget / 2; }
  }
  state.runDir = nextRunDir;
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

export async function closeCodexRun({ cancel = false } = {}) {
  if (state.provider !== 'openai') return;
  const sessions = [state.orchestrator, ...state.workers].filter(w => w?.active);
  if (!cancel && sessions.some(w => w.status === 'running'))
    throw new Error('Codex is still working. Stop or finish its active turns before switching runs.');
  await stopSessions(sessions);
  ctx.codexLease?.close();
  ctx.codexLease = null;
}

export async function stopSessions(sessions) {
  let timer;
  try {
    const exits = sessions.filter(w => w?.active).map(w => new Promise(resolve => {
      w.once('exit', resolve);
      w.kill();
    }));
    await Promise.race([
      Promise.all(exits),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('A session process has not exited. Retry after it closes.')), 5000);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

// a session host that outlived the previous skylla: its meta file, if the host pid is alive
function liveHost(name) {
  if (ctx.cli.directMode || !getProvider(state.provider).capabilities.attach) return null;
  const meta = readJson(join(state.runDir, 'hosts', `${name}.meta.json`));
  return meta && (meta.provider ?? 'claude') === state.provider && pidAlive(meta.pid) ? meta : null;
}

function reopenCodex(w) {
  const cwd = realpathSync(w.cwd);
  const project = realpathSync(state.cwd);
  if (cwd !== project && (w === state.orchestrator || cwd !== treeDir(project, w.name)))
    throw new Error('Saved Codex workspace is outside the assigned project or worktree.');
  const recovery = readRecovery(state.runDir, w);
  if (!w.cleared) {
    for (const entry of recovery.entries)
      w.pushLine(`[${entry.role} history] ${entry.text}`);
  }
  w.pushLine('[skylla] Cold recovery opens a fresh Codex thread. Saved context will be included with your next message.');
  if (recovery.interrupted || w.meteringGap)
    w.pushLine('[skylla] Prior work was interrupted. Check the workspace before continuing.');
  w.recover(recovery);
}

export function resumeRun(m, { keepMode = false } = {}) {
  m = normalizeManifest(m);
  state.provider = m.provider;
  state.continuedFrom = m.continuedFrom;
  state.pendingPlan = m.pendingPlan;
  state.planApproved = m.planApproved;
  state.title = m.title ?? null;
  if (!ctx.cli.permModeFromArgs && !keepMode && m.permMode)
    state.permMode = m.provider === 'openai' ? savedCodexMode(m) : m.permMode;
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
    try { if (m.provider === 'openai') reopenCodex(w); else if (live) w.attach(live); else w.resume(); }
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
  if (m.provider === 'openai') {
    try { reopenCodex(o); }
    catch (e) { o.status = 'error'; o.pushLine(`[skylla] resume failed: ${e.message}`); }
  } else if (liveOrch) {
    o.attach(liveOrch); // still running warm in its host: nothing to replay
  } else if (o.cleared) {
    o.resume(); // an empty orchestrator waits for user input, even after a restart
  } else if (o.sessionIds.length) {
    o.resume('[system] skylla was restarted and this run resumed. Workers are reattached but idle; any that died mid-task did not finish. Re-sync: review state, @@SEND continuation prompts to workers that should proceed, respawn from handoffs if a session is broken, or wrap up.');
  } else {
    startOrchestrator();
  }
}
