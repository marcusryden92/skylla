// Worker lifecycle: spawn, event wiring, handoff-recycle, retire.
import { join } from 'node:path';
import { sessionRecord } from '../manifest.js';
import { Worker, COLORS } from '../worker.js';
import { WORKER_PROMPT, CODEX_WORKER_PROMPT, MODEL_ALIASES, TASK_DONE, HANDOFF_REQUEST, endsWithMarker } from '../orchestrator.js';
import { governedModel } from '../util/models.js';
import { addWorktree } from '../util/git.js';
import { state, ctx, rerender, saveManifest, sysToOrch, totalCost, checkOpenAiTurn, rejectDirective } from './context.js';
import { formatSpend, spendStatus } from '../util/spend.js';
import { applyRateLimit } from './monitors.js';
import { acceptCodexHandoff, cancelCodexHandoff, chooseCodexModel, startCodexHandoff } from './codex-controls.js';
import { usableHandoff } from '../util/handoff.js';

// a worker session with this run's defaults (guards, permission mode, transport)
export const newWorker = opts => new Worker({
  provider: state.provider,
  systemPrompt: state.provider === 'openai' ? CODEX_WORKER_PROMPT : WORKER_PROMPT,
  settingsFile: ctx.guardsFile,
  permissionMode: state.permMode,
  direct: ctx.cli.directMode,
  hostsDir: join(state.runDir, 'hosts'),
  runDir: state.runDir,
  getBudget: () => state.budget,
  checkTurn: checkOpenAiTurn,
  ...opts,
});

export function spawnWorker({ name, model, prompt, worktree }) {
  // name becomes a worktree path, branch name, and prompt-file name; model reaches the CLI argv
  if (typeof name !== 'string' || name.toLowerCase() === 'orch' || !/^[\w-]{1,32}$/.test(name))
    return rejectDirective(`SPAWN rejected: invalid or reserved worker name "${String(name).slice(0, 40)}".`);
  if (typeof model !== 'string' || (!Object.hasOwn(MODEL_ALIASES, model) && !/^[a-zA-Z0-9.[\]-]{1,64}$/.test(model)))
    return rejectDirective(`SPAWN rejected: invalid model "${String(model).slice(0, 40)}".`);
  if (!state.planApproved)
    return rejectDirective(`SPAWN rejected: no user-approved plan. Emit @@PLAN and wait for approval.`);
  if (typeof prompt !== 'string' || !prompt.trim() || (worktree !== undefined && typeof worktree !== 'boolean'))
    return rejectDirective('SPAWN rejected: provide a prompt and a boolean worktree flag.');
  if (state.workers.some(w => w.name.toLowerCase() === name.toLowerCase())) return rejectDirective(`SPAWN rejected: ${name} already exists. Use @@SEND.`);
  if (state.workers.filter(w => w.active).length >= state.maxWorkers)
    return rejectDirective(`SPAWN rejected: worker cap (${state.maxWorkers}) reached.`);
  if (totalCost() >= state.budget)
    return rejectDirective(`SPAWN rejected: global budget $${state.budget} exhausted.`);
  const chosen = state.provider === 'openai' ? chooseCodexModel(model) : null;
  const blocked = state.provider === 'openai' && !chosen
    ? `Unavailable Codex model "${model}".` : checkOpenAiTurn(null, chosen?.id ?? model);
  if (blocked) return rejectDirective('SPAWN rejected: ' + blocked);
  if (state.provider === 'openai') {
    const approved = state.pendingPlan?.workers.find(w => w.name === name);
    if (!approved || chooseCodexModel(approved.model)?.id !== chosen.id)
      return rejectDirective(`SPAWN rejected: ${name} on ${model} is outside the approved plan. Use the approved name and model or submit a new @@PLAN.`);
  }

  // advisory only: the orchestrator weighs the meters and decides; the harness
  // doesn't silently override its model choice (the human can still /model)
  const governed = state.provider === 'claude' ? governedModel(model, state.planUsage) : model;
  if (governed !== model)
    sysToOrch(`governor advisory: plan usage is high - ${governed} would be a cheaper fit than ${model}. Proceeding with ${model} for ${name} as requested; weigh this for future spawns.`);

  let workCwd = state.cwd;
  if (worktree) {
    try { workCwd = addWorktree(state.cwd, name); }
    catch (e) { return rejectDirective(`SPAWN rejected: worktree failed: ${String(e.stderr ?? e.message).trim().slice(0, 300)}`); }
  }

  const w = newWorker({
    name,
    model: chosen?.id ?? (Object.hasOwn(MODEL_ALIASES, model) ? MODEL_ALIASES[model] : model),
    cwd: workCwd,
    color: COLORS[state.workers.length % COLORS.length],
  });
  wireWorker(w);
  state.workers.push(w);
  w.start(prompt);
}

export function recordShell(w) {
  w.on('shell', e => {
    state.shellLog.push({
      w: w.name, color: w.color, ts: Date.now(),
      cmd: String(e.cmd ?? '').slice(0, 200),
      out: String(e.out ?? '').split('\n').slice(0, 12).join('\n').slice(0, 1200),
    });
    if (state.shellLog.length > 200) state.shellLog.splice(0, state.shellLog.length - 200);
  });
}

export function wireWorker(w) {
  w.on('metering', saveManifest);
  w.on('opening', saveManifest);
  w.on('firstInput', saveManifest);
  w.on('ready', (_, { resume }) => { if (!resume) saveManifest(); });
  w.on('ratelimit', info => applyRateLimit(info, w));
  w.on('update', rerender);
  recordShell(w);
  w.on('turnBlocked', () => { if (w.handoffFile) cancelCodexHandoff(w); });
  w.on('text', text => {
    const codex = w.provider === 'openai';
    if (codex && w.session?.turn?.handoff) return acceptCodexHandoff(w, text);
    if (!codex && /^===HANDOFF_DONE===\s*$/m.test(text) && w.handoffFile) return recycleNow(w);
    if ((codex ? endsWithMarker(text, HANDOFF_REQUEST) : text.includes(HANDOFF_REQUEST)) && !w.handoffFile) {
      w.pushLine('[skylla] handoff requested by the session');
      return requestHandoff(w);
    }
    if (codex ? endsWithMarker(text, TASK_DONE) : text.includes(TASK_DONE)) {
      if (w.recyclePending) return requestHandoff(w);
      w.lastReport = text.replace(TASK_DONE, '').trim().slice(-1500);
      state.orchestrator?.send(`[${w.name} report] done (cost ${formatSpend(spendStatus([w]), w.provider)}):\n${w.lastReport}\n\n[system] ${w.name} is still alive. Once you accept this result and have no follow-up for it, @@KILL it.`);
    }
  });
  w.on('result', result => {
    saveManifest();
    if (result.handoff && w.handoffFile) cancelCodexHandoff(w);
    // budget + context guardrails, checked at turn boundaries
    if (w.provider === 'claude' && w.cost > state.perWorkerBudget) {
      sysToOrch(`${w.name} exceeded per-worker budget ($${w.cost.toFixed(2)}). It was paused; decide: @@SEND to continue deliberately, or @@KILL.`);
    }
    if (!result.compact && w.pendingCompact == null && w.contextPct != null && w.contextPct >= state.recycleAtPct && !w.recyclePending) {
      w.recyclePending = true; // recycled at next ===TASK_DONE===, not mid-flight
      w.pushLine(`[skylla] ctx ${w.contextPct}% - recycle pending at next task boundary`);
    }
    if (w.provider === 'claude' && totalCost() >= state.budget) {
      sysToOrch(`GLOBAL BUDGET $${state.budget} REACHED. No new spawns possible. Wrap up with @@DONE.`);
    }
  });
  w.on('exit', () => { rerender(); saveManifest(); });
}

export function requestHandoff(w, userNote) {
  if (w.provider === 'openai') return startCodexHandoff(w, userNote);
  const file = join(state.runDir, 'handoffs', `${w.name}-gen${w.generation}.md`);
  w.handoffFile = file;
  const note = userNote ? `The user asked for this handoff: "${userNote.slice(0, 500)}". Include anything in that request the next session must act on. ` : '';
  w.send(`${note}Before your context is recycled, write a handoff file to "${file}" containing: the goal, decisions made so far, current state, and concrete next steps. Then reply with exactly ===HANDOFF_DONE===`);
}

function recycleNow(w) {
  if (!usableHandoff(w.handoffFile)) {
    w.handoffFile = w.swapTo = null;
    w.recyclePending = false;
    w.pushLine('[skylla] Handoff file is missing or unusable. Retry /handoff.');
    return;
  }
  w.pushLine(`[skylla] recycling (gen ${w.generation} -> ${w.generation + 1})`);
  w.recyclePending = false;
  const handoff = w.handoffFile;
  w.handoffFile = null;
  const cb = () => {
    w.contextTokens = 0;
    if (w.swapTo) { w.model = MODEL_ALIASES[w.swapTo]; w.swapTo = null; }
    w.start(`You are resuming a task from a previous session. Read your handoff file at "${handoff}" and continue the work from there.`);
  };
  w.replaceSession(cb);
}

// stop the session (if live), then drop its panel; cost + manifest record are kept
export function killWorker(w) {
  if (w.active) { w.once('exit', () => retireWorker(w)); w.kill(); }
  else retireWorker(w);
}

function retireWorker(w) {
  state.retired.push({ ...sessionRecord(w), status: 'killed', retired: true });
  state.workers = state.workers.filter(x => x !== w);
  saveManifest();
  rerender();
}
