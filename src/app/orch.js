// The orchestrator session: its model ladder, directive handling, and handoffs.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from '../worker.js';
import { ORCHESTRATOR_PROMPT, MODEL_ALIASES, parseDirectives, codexOrchestratorPrompt } from '../orchestrator.js';
import { ORCH_LADDER, modelAlias } from '../util/models.js';
import { buildReport } from '../util/report.js';
import { state, ctx, rerender, saveManifest, sysToOrch, checkOpenAiTurn, rejectDirective } from './context.js';
import { applyRateLimit } from './monitors.js';
import { spawnWorker, killWorker, recordShell } from './workers.js';
import { acceptCodexHandoff, cancelCodexHandoff, chooseCodexModel, codexModels, startCodexHandoff } from './codex-controls.js';
import { usableHandoff } from '../util/handoff.js';

export const currentOrchModel = () => state.provider === 'openai' ? state.orchestrator?.model ?? ctx.orchModel
  : ctx.orchModel === 'auto' ? ORCH_LADDER[ctx.orchRung] : ctx.orchModel;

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
export function escalateOrch(reason, targetAlias, { assess = false } = {}) {
  const o = state.orchestrator;
  if (!o) return;
  if (o.provider === 'openai') return startCodexHandoff(o, reason, targetAlias ?? o.model);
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
  o.assessModel = assess;
  const file = join(state.runDir, 'handoffs', `orch-gen${o.generation}.md`);
  o.handoffFile = file;
  const sameModel = next && next === modelAlias(o.model);
  o.pushLine(`[skylla] ${sameModel ? `handing off to a fresh ${next} session` : next ? `switching to ${next}` : 'recycling'}: ${reason}`);
  const who = sameModel ? `a fresh ${next} session (same model, clean context)` : next ? `another model (${next})` : 'a fresh session';
  const assessNote = assess
    ? ` Also assess the remaining work: only if it genuinely needs a stronger model than ${next}, add a line "NEXT_MODEL: opus" or "NEXT_MODEL: fable" before the marker; otherwise the same model continues.`
    : '';
  o.send(`[system] Skylla is replacing you with ${who}: ${reason}. This is a real handoff: a new session takes over this dashboard panel and reads your file. Write a complete orchestrator handoff to "${file}": the user's task, overall plan and progress, every worker (name, model, assignment, status), budget spent, and concrete next steps.${assessNote} Then reply with exactly ===HANDOFF_DONE===`);
}

// User stopped a session mid-handoff: drop the pending handoff instead of leaving it stuck.
export function cancelHandoff(w, why) {
  if (w.provider === 'openai') cancelCodexHandoff(w);
  else if (w === state.orchestrator) {
    w.escalating = false;
    w.pendingModel = null;
    w.assessModel = false;
    // the swap never happened: un-retarget, or the next recycle would silently change model
    if (w.preEscalation) { Object.assign(ctx, w.preEscalation); w.preEscalation = null; }
    w.snoozeUntilPct = w.contextPct + 10; // don't re-trigger on the very next turn
  }
  w.handoffFile = null;
  w.swapTo = null;
  w.recyclePending = false;
  w.pushLine(`[skylla] handoff cancelled (${why}). Ask again or use /handoff when ready.`);
}

export const orchSysPrompt = model => (state.provider === 'openai' ? codexOrchestratorPrompt(model, codexModels()) : ORCHESTRATOR_PROMPT)
  + (Number.isFinite(state.budget)
    ? `\nHard caps: max ${state.maxWorkers} workers, global budget $${state.budget}, per-worker budget $${state.perWorkerBudget}.`
    : `\nHard caps: max ${state.maxWorkers} workers. The user set no budget limit (global or per-worker).`)
  + `\nYou are currently running as: ${model}.`;

// run report card: receipts for what each worker cost vs delivered
function writeReport(summary) {
  const file = join(state.runDir, 'report.md');
  writeFileSync(file, buildReport({ runId: ctx.runId, state, summary }));
  state.orchestrator?.pushLine(`[skylla] report written: ${file}`);
}

function completeRun(summary) {
  const orch = state.orchestrator;
  const retiring = state.workers.filter(w => w.status === 'killed' && w.active);
  if (retiring.length) {
    for (const w of retiring) w.once('exit', () => {
      if (state.orchestrator === orch && !state.done) completeRun(summary);
    });
    return;
  }
  state.done = true;
  writeReport(summary);
  saveManifest();
}

// the handoff file is written: replace the session with a fresh one that reads it
function finishHandoff(o, text) {
  const handoff = o.handoffFile;
  if (!usableHandoff(handoff)) return cancelHandoff(o, 'handoff file missing or unusable');
  const cb = () => {
    o.escalating = false;
    o.handoffFile = null;
    o.preEscalation = null;
    o.contextTokens = 0;
    let target = o.pendingModel ?? currentOrchModel();
    const rec = o.assessModel && text.match(/NEXT_MODEL:\s*(haiku|sonnet|opus|fable)\b/i)?.[1]?.toLowerCase();
    if (rec && rec !== target) {
      target = rec;
      retargetOrch(rec);
      o.pushLine(`[skylla] handoff assessment: continuing on ${rec}`);
    }
    o.pendingModel = null;
    o.assessModel = false;
    o.snoozeUntilPct = 0;
    o.model = MODEL_ALIASES[target] ?? target;
    o.systemPrompt = orchSysPrompt(o.model); // keep the "running as" line truthful
    o.start(`You are taking over as SKYLLA orchestrator mid-run. Read your predecessor's handoff at "${handoff}" and continue managing the run from there.`);
    saveManifest();
  };
  o.replaceSession(cb);
}

// one @@DIRECTIVE from the orchestrator's reply
function runDirective(d) {
  if (d.provider !== undefined && d.provider !== state.provider)
    return rejectDirective('Directive rejected: workers and sessions use the run provider.');
  if (d.kind === 'SPAWN') spawnWorker(d);
  else if (d.kind === 'SEND') {
    const w = state.workers.find(x => x.name === d.name);
    if (!w?.active || typeof d.prompt !== 'string' || !d.prompt.trim())
      return rejectDirective('SEND rejected: provide a live worker name and a prompt.');
    w.send(d.prompt);
  } else if (d.kind === 'KILL') {
    const w = state.workers.find(x => x.name === d.name);
    if (w) killWorker(w);
  } else if (d.kind === 'PLAN') {
    if (typeof d.summary !== 'string' || !d.summary.trim()) return rejectDirective('PLAN rejected: provide a summary.');
    const workers = Array.isArray(d.workers) ? d.workers.filter(w => w && typeof w.name === 'string' && typeof w.model === 'string')
      .map(({ name, model, task }) => ({ name, model, task: typeof task === 'string' ? task : undefined })) : [];
    if (state.provider === 'openai') {
      // Resolve "auto" before approval so the user sees the actual model and
      // a later change to the account default cannot change that approval.
      for (const w of workers) {
        const selected = chooseCodexModel(w.model);
        if (!selected) return rejectDirective(`PLAN rejected: unavailable Codex model "${w.model}".`);
        w.model = selected.id;
      }
    }
    const plan = { summary: d.summary, workers, estimate_eq: Number.isFinite(d.estimate_eq) && d.estimate_eq >= 0 ? d.estimate_eq : undefined };
    if (state.provider === 'openai' && JSON.stringify(state.pendingPlan) === JSON.stringify(plan)) return;
    state.pendingPlan = plan;
    state.planApproved = !!ctx.cli.autoApprove && !state.continuedFrom;
    saveManifest();
    if (state.planApproved) {
      sysToOrch('Plan auto-approved (--auto-approve). Proceed.');
    } else if (state.provider === 'claude') {
      sysToOrch('Plan received. The user must approve it - do NOT spawn until you get confirmation.');
    }
    rerender();
  } else if (d.kind === 'DONE') {
    if (state.done || typeof d.summary !== 'string') return;
    completeRun(d.summary);
  } else if (d.kind === 'HANDOFF') {
    const model = state.provider === 'openai' ? d.model ?? currentOrchModel()
      : d.model && Object.hasOwn(MODEL_ALIASES, String(d.model).toLowerCase()) ? String(d.model).toLowerCase() : currentOrchModel();
    escalateOrch(`handoff: ${d.reason ?? 'requested'}`, model);
  } else if (d.kind === 'ESCALATE') {
    if (state.provider === 'openai') return rejectDirective('Codex has no automatic model ladder. Use @@HANDOFF with an available model.');
    escalateOrch(`self-reported: ${d.reason ?? 'unspecified'}`);
  } else {
    rejectDirective(`Could not parse directive: ${d.raw}`);
  }
}

export function buildOrchestrator(model) {
  const orchRunDir = state.runDir; // capture at build time so an old orchestrator doesn't write into a new run's log
  const o = new Worker({
    name: 'orch',
    provider: state.provider,
    model,
    cwd: state.cwd,
    color: 'white',
    systemPrompt: orchSysPrompt(model),
    permissionMode: state.permMode,
    direct: ctx.cli.directMode,
    hostsDir: join(state.runDir, 'hosts'),
    runDir: state.runDir,
    getBudget: () => state.budget,
    checkTurn: checkOpenAiTurn,
    // delegation must go through @@SPAWN so workers are real, visible, budgeted
    // sessions - built-in subagents would hide inside the orchestrator's session
    disallowedTools: ['Agent', 'Task'],
  });
  o.on('opening', saveManifest);
  o.on('metering', saveManifest);
  o.on('exit', () => { if (o.provider === 'openai') saveManifest(); });
  o.on('firstInput', saveManifest);
  o.on('ready', (_, { resume }) => { if (!resume) saveManifest(); });
  o.on('update', rerender);
  o.on('turnBlocked', () => { if (o.handoffFile) cancelCodexHandoff(o); });
  o.on('ratelimit', info => applyRateLimit(info, o));
  recordShell(o);
  o.on('text', text => {
    appendFileSync(join(orchRunDir, 'orch.log'), text + '\n---\n');
    if (o.provider === 'openai' && o.session?.turn?.handoff)
      return acceptCodexHandoff(o, text, () => { o.systemPrompt = orchSysPrompt(o.model); });
    if (/^===HANDOFF_DONE===\s*$/m.test(text) && o.escalating) return finishHandoff(o, text);
    o.lastReply = text.slice(0, 6000);
    for (const d of parseDirectives(text)) runDirective(d);
  });
  o.on('result', result => {
    saveManifest();
    if (result.handoff && o.handoffFile) cancelHandoff(o, 'handoff marker or summary missing');
    if (result.handoff || result.compact || o.pendingCompact != null) return;
    // code-side escalation trigger: context pressure the model can't be trusted to notice
    if (o.contextPct != null && o.contextPct >= Math.max(state.recycleAtPct, o.snoozeUntilPct ?? 0) && !o.escalating)
      escalateOrch(`context at ${o.contextPct}%`, modelAlias(o.model) ?? currentOrchModel(), { assess: true });
  });
  state.orchestrator = o;
  return o;
}

export function startOrchestrator(effort) {
  if (ctx.task && !state.title) state.title = ctx.task.trim().split('\n')[0].slice(0, 140);
  const model = currentOrchModel();
  const o = buildOrchestrator(state.provider === 'openai' ? model : MODEL_ALIASES[model] ?? model);
  if (effort) o.effort = effort;
  o.start(ctx.task ?? (state.provider === 'claude' ? 'No initial task given. Greet the user briefly and wait for instructions.' : undefined));
}
