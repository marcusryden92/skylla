// The orchestrator session: its model ladder, directive handling, and handoffs.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from '../worker.js';
import { ORCHESTRATOR_PROMPT, MODEL_ALIASES, parseDirectives } from '../orchestrator.js';
import { ORCH_LADDER, modelAlias } from '../util/models.js';
import { buildReport } from '../util/report.js';
import { state, ctx, rerender, saveManifest, sysToOrch, totalCost } from './context.js';
import { applyRateLimit } from './monitors.js';
import { spawnWorker, killWorker, recordShell } from './workers.js';

export const currentOrchModel = () => ctx.orchModel === 'auto' ? ORCH_LADDER[ctx.orchRung] : ctx.orchModel;

// point the orchestrator's model choice at `alias`: in auto mode that moves the
// ladder rung, a pinned model stays pinned to the new choice
export function retargetOrch(alias) {
  if (ctx.orchModel === 'auto') {
    const r = ORCH_LADDER.indexOf(alias);
    if (r >= 0) ctx.orchRung = r;
  } else {
    ctx.orchModel = alias;
  }
}

// targetAlias: explicit model to swap to (user request); otherwise climb the auto ladder.
export function escalateOrch(reason, targetAlias) {
  const o = state.orchestrator;
  if (!o) return;
  if (o.escalating) { // already pending (e.g. an earlier one was interrupted): re-issue with the new target
    o.escalating = false;
    o.pushLine('[skylla] re-issuing pending handoff');
  }
  o.preEscalation ??= { orchModel: ctx.orchModel, orchRung: ctx.orchRung }; // restored if the user cancels
  let next = null;
  if (targetAlias) {
    next = targetAlias;
    retargetOrch(targetAlias);
  } else {
    const canClimb = ctx.orchModel === 'auto' && ctx.orchRung < ORCH_LADDER.length - 1;
    if (canClimb) { ctx.orchRung += 1; next = ORCH_LADDER[ctx.orchRung]; }
    // else: same model, fresh context (plain recycle)
  }
  o.escalating = true;
  o.pendingModel = next;
  const file = join(state.runDir, 'handoffs', `orch-gen${o.generation}.md`);
  o.handoffFile = file;
  const sameModel = next && next === modelAlias(o.model);
  o.pushLine(`[skylla] ${sameModel ? `handing off to a fresh ${next} session` : next ? `switching to ${next}` : 'recycling'}: ${reason}`);
  const who = sameModel ? `a fresh ${next} session (same model, clean context)` : next ? `another model (${next})` : 'a fresh session';
  o.send(`[system] Skylla is replacing you with ${who}: ${reason}. This is a real handoff: a new session takes over this dashboard panel and reads your file. Write a complete orchestrator handoff to "${file}": the user's task, overall plan and progress, every worker (name, model, assignment, status), budget spent, and concrete next steps. Then reply with exactly ===HANDOFF_DONE===`);
}

// User stopped a session mid-handoff: drop the pending handoff instead of leaving it stuck.
export function cancelHandoff(w, why) {
  if (w === state.orchestrator) {
    w.escalating = false;
    w.pendingModel = null;
    // the swap never happened: un-retarget, or the next recycle would silently change model
    if (w.preEscalation) { Object.assign(ctx, w.preEscalation); w.preEscalation = null; }
  }
  w.handoffFile = null;
  w.swapTo = null;
  w.pushLine(`[skylla] handoff cancelled (${why}). Ask again or use /handoff when ready.`);
}

export const orchSysPrompt = model => ORCHESTRATOR_PROMPT
  + (Number.isFinite(state.budget)
    ? `\nHard caps: max ${state.maxWorkers} workers, global budget $${state.budget}, per-worker budget $${state.perWorkerBudget}.`
    : `\nHard caps: max ${state.maxWorkers} workers. The user set no budget limit (global or per-worker).`)
  + `\nYou are currently running as: ${model}. Tier judgments above refer to this.`;

// run report card: receipts for what each worker cost vs delivered
function writeReport(summary) {
  const file = join(state.runDir, 'report.md');
  writeFileSync(file, buildReport({ runId: ctx.runId, state, total: totalCost(), summary }));
  state.orchestrator?.pushLine(`[skylla] report written: ${file}`);
}

// the handoff file is written: replace the session with a fresh one that reads it
function finishHandoff(o) {
  const handoff = o.handoffFile;
  const cb = () => {
    o.escalating = false;
    o.preEscalation = null;
    o.contextTokens = 0;
    const target = o.pendingModel ?? currentOrchModel();
    o.pendingModel = null;
    o.model = MODEL_ALIASES[target] ?? target;
    o.systemPrompt = orchSysPrompt(o.model); // keep the "running as" line truthful
    o.start(`You are taking over as SKYLLA orchestrator mid-run. Read your predecessor's handoff at "${handoff}" and continue managing the run from there.`);
    saveManifest();
  };
  if (o.live) { o.once('exit', cb); o.kill(); } else cb();
}

// one @@DIRECTIVE from the orchestrator's reply
function runDirective(d) {
  if (d.kind === 'SPAWN') spawnWorker(d);
  else if (d.kind === 'SEND') {
    const w = state.workers.find(x => x.name === d.name);
    if (w) w.ackDue = 0; // follow-up work = the report was acted on
    w ? w.send(d.prompt) : sysToOrch(`SEND rejected: no worker named ${d.name}.`);
  } else if (d.kind === 'KILL') {
    const w = state.workers.find(x => x.name === d.name);
    w ? killWorker(w) : sysToOrch(`KILL rejected: no worker named ${d.name}.`);
  } else if (d.kind === 'PLAN') {
    state.pendingPlan = { summary: d.summary, workers: d.workers ?? [], estimate_eq: d.estimate_eq };
    if (ctx.cli.autoApprove) {
      state.planApproved = true;
      sysToOrch('Plan auto-approved (--auto-approve). Proceed.');
    } else {
      state.planApproved = false; // a new/changed plan always re-gates
      sysToOrch('Plan received. The user must approve it - do NOT spawn until you get confirmation.');
    }
    rerender();
  } else if (d.kind === 'DONE') {
    const alive = state.workers.filter(w => w.live);
    if (alive.length) {
      for (const w of alive) w.ackDue = 0; // this message covers them
      sysToOrch(`DONE received, but ${alive.map(w => w.name).join(', ')} ${alive.length > 1 ? 'are' : 'is'} still alive and on the dashboard. @@KILL each one you are finished with (or say why it should stay).`);
    }
    state.done = true;
    writeReport(d.summary);
    saveManifest();
  } else if (d.kind === 'HANDOFF') {
    const model = d.model && MODEL_ALIASES[String(d.model).toLowerCase()] ? String(d.model).toLowerCase() : currentOrchModel();
    escalateOrch(`handoff: ${d.reason ?? 'requested'}`, model);
  } else if (d.kind === 'ESCALATE') {
    escalateOrch(`self-reported: ${d.reason ?? 'unspecified'}`);
  } else {
    sysToOrch(`Could not parse directive: ${d.raw}`);
  }
}

// A reported-done worker the orchestrator neither killed nor sent more work by the
// end of the turn that read its report: it was likely forgotten after a long run of
// tool calls. Nudge once per report; the kill itself stays the orchestrator's call.
function remindUnackedWorkers() {
  const due = state.workers.filter(w => w.ackDue > 0 && --w.ackDue === 0 && w.live && w.status !== 'running');
  if (!due.length) return;
  const names = due.map(w => w.name).join(', ');
  sysToOrch(`${names} reported done and ${due.length > 1 ? 'are' : 'is'} still alive (your last turn issued no @@KILL or @@SEND for ${due.length > 1 ? 'them' : 'it'}). If you have accepted the result, @@KILL now; if you still need ${due.length > 1 ? 'them' : 'it'}, ignore this.`);
}

export function buildOrchestrator(model) {
  const orchRunDir = state.runDir; // capture at build time so an old orchestrator doesn't write into a new run's log
  const o = new Worker({
    name: 'orch',
    model,
    cwd: state.cwd,
    color: 'white',
    systemPrompt: orchSysPrompt(model),
    permissionMode: state.permMode,
    direct: ctx.cli.directMode,
    hostsDir: join(state.runDir, 'hosts'),
    // delegation must go through @@SPAWN so workers are real, visible, budgeted
    // sessions - built-in subagents would hide inside the orchestrator's session
    disallowedTools: ['Agent', 'Task'],
  });
  o.on('update', rerender);
  o.on('ratelimit', info => applyRateLimit(info, o.model));
  recordShell(o);
  o.on('text', text => {
    appendFileSync(join(orchRunDir, 'orch.log'), text + '\n---\n');
    if (text.includes('===HANDOFF_DONE===') && o.escalating) return finishHandoff(o);
    for (const d of parseDirectives(text)) runDirective(d);
  });
  o.on('result', () => {
    saveManifest();
    if (!o.escalating) remindUnackedWorkers();
  });
  state.orchestrator = o;
  return o;
}

export function startOrchestrator(effort) {
  if (ctx.task && !state.title) state.title = ctx.task.trim().split('\n')[0].slice(0, 140);
  const o = buildOrchestrator(MODEL_ALIASES[currentOrchModel()] ?? currentOrchModel());
  if (effort) o.effort = effort;
  o.start(ctx.task ?? 'No initial task given. Greet the user briefly and wait for instructions.');
}
