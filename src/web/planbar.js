import { api } from './api.js';

// --- spend gate UI ---
const planbar = document.getElementById('planbar');
document.getElementById('plan-approve').addEventListener('click', () =>
  fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: '/approve' }) }));
document.getElementById('plan-reject').addEventListener('click', () => {
  const reason = prompt('Reject reason (optional):') ?? '';
  fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `/reject ${reason}`.trim() }) });
});
export function renderPlan(s) {
  const show = s.pendingPlan && !s.planApproved;
  planbar.hidden = !show;
  if (!show) return;
  const p = s.pendingPlan;
  const ws = (p.workers ?? []).filter(Boolean).map(w => `${w.name}:${w.model}`).join('  ');
  const detail = document.getElementById('plan-det');
  detail.textContent = [ws, p.summary].filter(Boolean).join('  —  ');
  detail.title = detail.textContent;
  document.getElementById('plan-est').textContent = Number.isFinite(p.estimate_eq)
    ? `~$${p.estimate_eq}${s.provider === 'openai' ? ' API estimate' : 'eq'}` : '';
}
