import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkOpenAiTurn, ctx, rerender, state } from './context.js';
import { HANDOFF_DONE, endsWithMarker } from '../orchestrator.js';

export function codexModels(w = state.orchestrator) {
  return ctx.providerModels ?? w?.session?.models ?? [];
}

export function chooseCodexModel(id, w) {
  const models = codexModels(w);
  return id === 'auto' ? models.find(m => m.isDefault) : models.find(m => m.id === id);
}

export function cancelCodexHandoff(w) {
  if (w.handoffPrompt) {
    w.session?.dropQueuedSend(w.handoffPrompt);
    w.pendingSends = w.pendingSends.filter(text => text !== w.handoffPrompt);
  }
  w.handoffFile = w.handoffPrompt = w.handoffTarget = null;
  w.handoffWritten = false;
  w.recyclePending = false;
  w.snoozeUntilPct = (w.contextPct ?? 0) + 10;
}

export function startCodexHandoff(w, note, model = w.model) {
  const selected = chooseCodexModel(model, w);
  const error = !w.ready ? 'Codex session is not ready.'
    : w.handoffFile ? 'A handoff is already pending.'
    : !selected ? `Unavailable Codex model "${model}".`
    : checkOpenAiTurn(w, selected.id) ?? checkOpenAiTurn(w, w.model);
  if (error) {
    w.pushLine('[skylla] ' + error);
    return rerender();
  }
  w.handoffFile = join(state.runDir, 'handoffs', `${w.name}-gen${w.generation}-${randomUUID()}.md`);
  w.handoffTarget = selected;
  w.handoffPrompt = '[system] Use skylla_handoff to submit your current goal, decisions, state, and next steps. ' +
    `Then reply with ${HANDOFF_DONE} on its own final line. Handoff request: ${String(note ?? '').slice(0, 1000)}`;
  w.send(w.handoffPrompt);
}

export function acceptCodexHandoff(w, text, updatePrompt) {
  if (!w.session?.turn?.handoff || !endsWithMarker(text, HANDOFF_DONE)) return false;
  let contents;
  try {
    if (!w.handoffWritten || !w.handoffFile) throw new Error();
    const stat = lstatSync(w.handoffFile);
    if (!stat.isFile() || stat.size > 24_000) throw new Error();
    contents = readFileSync(w.handoffFile, 'utf8');
    if (!contents.trim()) throw new Error();
  } catch {
    cancelCodexHandoff(w);
    w.pushLine('[skylla] Handoff requires a saved summary from skylla_handoff. Retry /handoff.');
    return true;
  }
  const model = w.handoffTarget;
  const queued = w.session.takeQueuedSends();
  cancelCodexHandoff(w);
  w.replaceSession(() => {
    w.model = model.id;
    if (!model.efforts.includes(w.effort)) w.effort = undefined;
    updatePrompt?.();
    w.snoozeUntilPct = 0;
    w.pendingSends.unshift(...queued);
    w.start('Continue this task from the handoff summary below. Check the workspace before repeating actions.\n\n' + contents);
  });
  return true;
}
