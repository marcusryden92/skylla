// Status bar: plan usage meter and the clickable budget cap.
import { ago } from './util.js';
import { api } from './api.js';
import { lastState } from './render.js';
import { parseLauncherBudget } from './launcher.js';

// plan meter: always visible; says how fresh each number is
export function renderPlanUsage(pu, provider) {
  const wrap = document.getElementById('s-plan-wrap');
  const el = document.getElementById('s-plan');
  wrap.hidden = false;
  if (provider === 'openai') {
    el.textContent = (pu?.windows ?? []).map(w => `${w.minutes == null ? 'quota' : w.minutes + 'm'} ${w.percent}%`).join(' · ') || 'unavailable';
    wrap.title = 'ChatGPT quota usage';
    el.style.color = '';
    el.style.opacity = '';
    return;
  }
  if (!pu || (pu.session == null && pu.weekly == null && !(pu.scoped ?? []).length)) {
    el.textContent = '—';
    el.style.color = '';
    wrap.title = 'No usage data yet: it arrives with the first API call of any session.';
    return;
  }
  // each source gets its own age in whole minutes since it was fetched: "(3m)"
  const mins = t => t ? ' (' + Math.floor((Date.now() - t) / 60000) + 'm)' : '';
  const mainAt = pu.liveAt ?? pu.endpointAt ?? null;
  const stale = !mainAt || Date.now() - mainAt > 10 * 60000;
  const main = [];
  if (pu.session != null) main.push('session ' + pu.session + '%');
  if (pu.weekly != null) main.push('week ' + pu.weekly + '%');
  const parts = main.length ? [main.join(' · ') + mins(mainAt)] : [];
  // each per-model meter carries its own age: live ones refresh with that model's requests
  for (const sc of pu.scoped ?? []) parts.push(sc.name + ' ' + sc.percent + '%' + mins(sc.at ?? pu.scopedAt));
  el.textContent = parts.join(' · ');
  const worst = Math.max(pu.session ?? 0, pu.weekly ?? 0, ...(pu.scoped ?? []).map(x => x.percent));
  el.style.color = pu.status === 'rejected' || worst >= 90 ? '#f87171' : pu.status === 'allowed_warning' || worst >= 70 ? '#facc15' : '';
  el.style.opacity = stale ? '.6' : '';
  const t = ts => new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  wrap.title = [
    mainAt ? 'session/week updated ' + ago(mainAt) + (pu.liveAt ? ' (live, from your sessions)' : ' (usage endpoint)') : null,
    pu.sessionResetsAt ? 'session resets ' + t(pu.sessionResetsAt) : null,
    pu.weeklyResetsAt ? 'week resets ' + t(pu.weeklyResetsAt) : null,
    ...(pu.scoped ?? []).map(sc => sc.name + ' updated ' + ago(sc.at ?? pu.scopedAt) + (sc.live ? ' (live, from a ' + sc.name + ' session)' : ' (usage endpoint)') + (sc.resetsAt ? ', resets ' + t(sc.resetsAt) : '')),
  ].filter(Boolean).join('\n');
}

// click the cap to raise/lower the run budget
document.getElementById('s-cap-wrap').addEventListener('click', () => {
  const cur = lastState ? (lastState.budget ?? 'unlimited') : 0;
  const v = prompt('Run budget cap (eq), or "unlimited". Spent so far: ' + (document.getElementById('s-run')?.textContent ?? '?'), String(cur));
  if (v == null) return;
  const n = parseLauncherBudget(v);
  if (n == null) return alert('Not a number: ' + v);
  fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: '/budget ' + (n === 'unlimited' ? 'unlimited' : n) }) });
});
