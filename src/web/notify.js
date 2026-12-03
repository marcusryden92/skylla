// Toasts: fire when something needs you and the window isn't focused.
import { sessionsOf, totalsOf } from './util.js';

if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
  const reqPerm = () => { Notification.requestPermission(); };
  document.addEventListener('click', reqPerm, { once: true });
  document.addEventListener('keydown', reqPerm, { once: true });
}
const prevNote = { done: false, budget: false, states: {} };

// called with every snapshot: compares it to the previous one and toasts what changed
export function notifyTransitions(s) {
  if (typeof Notification === 'undefined') return;
  const totalCost = totalsOf(s).cost;
  const fire = (t, b) => { if (!document.hasFocus()) try { new Notification(t, { body: b }); } catch { /* no perms */ } };
  if (s.done && !prevNote.done) fire('skylla: run complete', `total ${totalCost.toFixed(2)}eq`);
  prevNote.done = s.done;
  const nearBudget = s.budget != null && totalCost > s.budget * 0.8;
  if (nearBudget && !prevNote.budget) fire('skylla: near budget', `${totalCost.toFixed(2)} of ${s.budget}eq`);
  prevNote.budget = nearBudget;
  if (s.pendingPlan && !s.planApproved && prevNote.plan !== JSON.stringify(s.pendingPlan)) {
    fire('skylla: plan awaiting approval', s.pendingPlan.summary ?? '');
    prevNote.plan = JSON.stringify(s.pendingPlan);
  }
  for (const w of sessionsOf(s)) {
    const sig = w.stalled && w.status === 'running' ? 'stalled' : w.status;
    const prev = prevNote.states[w.name];
    if (prev && prev !== sig) {
      if (sig === 'error') fire(`skylla: ${w.name} errored`, w.lines.at(-1) ?? '');
      if (sig === 'stalled') fire(`skylla: ${w.name} stalled`, 'no activity for 4+ minutes');
    }
    prevNote.states[w.name] = sig;
    const permSig = w.perm ? `${w.name}:${w.perm.tool}:${w.perm.detail}` : null;
    if (permSig && prevNote['perm_' + w.name] !== permSig)
      fire(`skylla: ${w.name} needs permission`, `[${w.perm.tool}] ${w.perm.detail}`);
    prevNote['perm_' + w.name] = permSig;
  }
}
