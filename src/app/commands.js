// Everything the user types: routing to a session, slash commands, plain messages.
import { PERM_MODES } from '../util/args.js';
import { parseBudget, fmtBudget } from '../util/budget.js';
import { modelAlias } from '../util/models.js';
import { looksLikeHandoff } from '../util/handoff.js';
import { state, ctx, rerender, saveManifest, sysToOrch } from './context.js';
import { formatSpend, runSessions, spendStatus } from '../util/spend.js';
import { requestHandoff, killWorker } from './workers.js';
import { currentOrchModel, escalateOrch, cancelHandoff } from './orch.js';
import { setBudget, setPermMode, swapModel } from './settings.js';
import { codexModels } from './codex-controls.js';

// "@w1 msg" or "@<session-id prefix> msg" routes to that worker; default orchestrator.
// "/model <alias>" (routable with @) swaps that session's model via handoff-recycle.
export function handleUserInput(text, requestId) {
  if (ctx.switchingRun) return;
  text = text.trim();
  if (!text) return;
  if (state.launcher) {
    const pm = text.match(/^\/mode\s+(\S+)\s*$/); // mode can be picked before starting
    if (pm && PERM_MODES[pm[1].toLowerCase()]) { state.permMode = PERM_MODES[pm[1].toLowerCase()]; return rerender(); }
    return;
  }
  let target = state.orchestrator;
  const m = text.match(/^@(\S+)\s+([\s\S]+)/);
  if (m) {
    const tok = m[1].toLowerCase();
    target = [state.orchestrator, ...state.workers].find(w =>
      w && (w.name.toLowerCase() === tok || w.sessionIds.some(id => id.toLowerCase().startsWith(tok))));
    if (!target) {
      state.orchestrator?.pushLine(`[skylla] no worker matching @${m[1]} - sent nowhere`);
      return rerender();
    }
    text = m[2];
  }
  // Dashboard clicks refer to one exact card. Typed commands target the current request.
  if (requestId !== undefined && (!target?.permRequests?.length || target.permRequests[0].id !== requestId)) {
    target?.pushLine('[skylla] request expired. No answer sent.');
    return rerender();
  }
  const mm = text.match(/^\/model\s+(\S+)\s*$/);
  if (mm) return swapModel(target, target?.provider === 'openai' ? mm[1] : mm[1].toLowerCase());
  if (/^\/approve\s*$/.test(text)) {
    if (!state.pendingPlan) state.orchestrator?.pushLine('[skylla] no plan pending approval');
    else {
      state.planApproved = true;
      saveManifest();
      state.orchestrator?.pushLine('[skylla] plan APPROVED');
      const assignments = state.provider === 'openai'
        ? state.pendingPlan.workers.map(w => `${w.name} on ${w.model}`).join(', ') : '';
      sysToOrch('Plan APPROVED by the user. Proceed with the approved spawns.' + (assignments ? ' Approved workers include ' + assignments + '.' : ''));
    }
    return rerender();
  }
  const rj = text.match(/^\/reject(?:\s+([\s\S]+))?$/);
  if (rj) {
    if (!state.pendingPlan) state.orchestrator?.pushLine('[skylla] no plan pending approval');
    else {
      state.pendingPlan = null;
      state.planApproved = false;
      saveManifest();
      state.orchestrator?.pushLine('[skylla] plan REJECTED');
      sysToOrch(`Plan REJECTED by the user${rj[1] ? `: ${rj[1]}` : ''}. Revise and emit a new @@PLAN.`);
    }
    return rerender();
  }
  // "/answer <text>" or "/answer {json}" (the tile's option buttons send { question: label })
  const ans = text.match(/^\/answer\s+([\s\S]+)$/);
  if (ans) {
    let answers = null;
    if (ans[1].trim().startsWith('{')) {
      try {
        const o = JSON.parse(ans[1]);
        if (o && typeof o === 'object' && !Array.isArray(o)) answers = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
      } catch { /* not JSON: treat as free text */ }
    }
    if (target.permRequests?.[0]?.tool !== 'AskUserQuestion') target.pushLine('[skylla] no question pending');
    else if (answers) target.respondPermission(true, answers, requestId);
    else target.answerAll(ans[1].trim());
    return rerender();
  }
  const perm = text.match(/^\/(allow|deny)\s*$/);
  if (perm) {
    if (!target.permRequests?.length) target.pushLine('[skylla] no permission request pending');
    else target.respondPermission(perm[1] === 'allow', undefined, requestId);
    return rerender();
  }
  const bm = text.match(/^\/budget(?:\s+(\+)?(\d+(?:\.\d+)?|\S+(?: limit)?))?\s*$/i);
  if (bm) {
    if (!bm[2]) {
      state.orchestrator?.pushLine(`[skylla] budget ${fmtBudget(state.budget)}, spent ${formatSpend(spendStatus(runSessions(state)), state.provider)}. Use /budget 30, /budget +10 or /budget unlimited`);
      return rerender();
    }
    const n = parseBudget(bm[2]);
    if (n === undefined) {
      state.orchestrator?.pushLine(`[skylla] /budget: "${bm[2]}" is not a number. Use /budget 30, /budget +10 or /budget unlimited`);
      return rerender();
    }
    if (bm[1] && !Number.isFinite(state.budget)) {
      state.orchestrator?.pushLine('[skylla] budget is unlimited - set an absolute cap first, e.g. /budget 30');
      return rerender();
    }
    setBudget(bm[1] ? state.budget + n : n);
    return rerender();
  }
  const ef = text.match(/^\/effort(?:\s+(\S+))?\s*$/);
  if (ef) {
    if (target.provider === 'openai') {
      const efforts = codexModels(target).find(m => m.id === target.model)?.efforts ?? [];
      if (ef[1] && efforts.includes(ef[1]) && target.setEffort(ef[1])) {
        target.pushLine(`[skylla] effort ${ef[1]} applies to the next Codex turn`);
        saveManifest();
      } else target.pushLine(`[skylla] effort ${target.effort ?? 'default'}. Available: ${efforts.join(', ') || 'unavailable'}`);
      return rerender();
    }
    const level = ef[1]?.toLowerCase();
    if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(level)) {
      target.pushLine(`[skylla] effort is ${target.effort ?? 'default'}. Use /effort low | medium | high | xhigh | max`);
    } else if (level === target.effort) {
      target.pushLine(`[skylla] already at effort ${level}`);
    } else {
      target.pushLine(`[skylla] setting effort to ${level}`);
      target.setEffort(level);
      saveManifest();
    }
    return rerender();
  }
  if (/^\/restart\s*$/.test(text)) {
    const r = ctx.requestRestart();
    if (r?.text) state.orchestrator?.pushLine(`[skylla] ${r.text}`);
    return rerender();
  }
  const pm = text.match(/^\/mode(?:\s+(\S+))?\s*$/);
  if (pm) {
    const mode = pm[1] && PERM_MODES[pm[1].toLowerCase()];
    if (state.provider === 'openai') {
      const current = state.permMode === 'bypassPermissions' ? 'Bypass (edits and commands)'
        : state.permMode === 'acceptEdits' ? 'Accept edits (no commands)' : 'Ask before edits (no commands)';
      state.orchestrator?.pushLine(`[skylla] ${current}. Choose --mode bypass, bypass-edits or manual at launch. Plan approval is separate.`);
    } else if (!mode) state.orchestrator?.pushLine(`[skylla] mode is ${state.permMode}. Use /mode ask | auto | bypass | manual`);
    else setPermMode(mode);
    return rerender();
  }
  if (/^\/remote\s*$/.test(text)) {
    const r = ctx.requestRemote();
    state.orchestrator?.pushLine(`[skylla] ${r.text}`);
    return rerender();
  }
  if (/^\/(stop|esc)\s*$/.test(text)) {
    target?.interrupt();
    if (target?.escalating || target?.handoffFile) cancelHandoff(target, 'interrupted by the user');
    return;
  }
  if (/^\/status\s*$/.test(text)) {
    target.pushLine(`[skylla] ${target.name}: ${target.model} · gen ${target.generation} · ctx ${target.contextPct == null ? 'unavailable' : target.contextPct + '%'} · ${formatSpend(spendStatus([target]), target.provider)} · ${target.status} · session ${target.sessionIds.at(-1)?.slice(0, 8) ?? '-'}`);
    return rerender();
  }
  const compact = text.match(/^\/compact(?:\s+([\s\S]+))?$/i);
  if (compact) {
    target.compact(compact[1]?.trim());
    return rerender();
  }
  if (/^\/clear$/i.test(text)) {
    if (target.escalating || target.handoffFile) cancelHandoff(target, 'context cleared');
    if (target === state.orchestrator) {
      state.pendingPlan = null;
      state.planApproved = false;
      state.done = false;
    }
    target.clear();
    return rerender();
  }
  // A handoff transfers work to a fresh session, optionally on another model.
  // /handoff is the canonical name; /recycle and /pipe are aliases.
  const rc = text.match(/^\/(?:handoff|recycle|pipe)(?:\s+(\S+))?\s*$/i);
  if (rc) {
    if (target?.provider === 'openai') {
      if (rc[1]) return swapModel(target, rc[1], { fresh: true });
      return requestHandoff(target, 'User requested a fresh context.');
    }
    // /recycle fable == /model fable; same-model /recycle falls through to a plain refresh
    if (rc[1] && modelAlias(target.model) !== rc[1].toLowerCase())
      return swapModel(target, rc[1].toLowerCase(), { fresh: true });
    if (target === state.orchestrator) escalateOrch('user requested recycle', currentOrchModel());
    else if (target.active) { target.pushLine('[skylla] manual recycle via handoff'); requestHandoff(target); }
    else { target.pushLine('[skylla] not running - nothing to recycle'); rerender(); }
    return;
  }
  if (/^\/kill\s*$/.test(text)) {
    if (target === state.orchestrator) {
      target.pushLine('[skylla] cannot /kill the orchestrator (use the model dropdown or just close skylla)');
      return rerender();
    }
    killWorker(target);
    return;
  }
  if (target?.provider === 'openai' && /^\/[a-z][\w-]*(?:\s|$)/i.test(text)) {
    target.pushLine('[skylla] Unsupported Codex command: ' + text.split(/\s/)[0]);
    return rerender();
  }
  // Plain-language handoff ("hand off to a fresh agent", "replace yourself"):
  // the wording is only a hint, never a trigger - a message that merely mentions
  // a handoff must not replace the session. The model decides; we just remind it
  // of the real mechanism (models, haiku especially, otherwise reach for their
  // built-in subagent, which stays inside the session and never shows on the dashboard).
  if (target === state.orchestrator && !state.title) state.title = text.split('\n')[0].slice(0, 140);
  if (target?.active && looksLikeHandoff(text)) {
    const how = target === state.orchestrator
      ? 'emit @@HANDOFF {"reason":"...","model":"<model, if they named one>"}'
      : 'reply with a line containing exactly ===HANDOFF_REQUEST===';
    target.send(`${text}\n\n[skylla] note: this message mentions a handoff. Only if the user is actually asking you to hand off / be replaced by a fresh session, ${how} - do not use a subagent for that. If they are just talking about handoffs, ignore this note and answer normally.`);
    return;
  }
  target?.send(text);
}
