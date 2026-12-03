// Status bar: run/week spend, the real plan meters, burn rate, and the clickable budget cap.
import { send } from '../api.js';
import { ago, parseBudget, totalsOf } from '../util.js';

// plan meter: always visible; says how fresh each number is
function PlanUsage({ usage: pu }) {
  if (!pu || (pu.session == null && pu.weekly == null && !(pu.scoped ?? []).length)) {
    return <span id="s-plan-wrap" title="No usage data yet: it arrives with the first API call of any session.">plan <b id="s-plan">—</b></span>;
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
  const worst = Math.max(pu.session ?? 0, pu.weekly ?? 0, ...(pu.scoped ?? []).map(x => x.percent));
  const color = pu.status === 'rejected' || worst >= 90 ? '#f87171'
    : pu.status === 'allowed_warning' || worst >= 70 ? '#facc15' : undefined;
  const t = ts => new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const title = [
    mainAt ? 'session/week updated ' + ago(mainAt) + (pu.liveAt ? ' (live, from your sessions)' : ' (usage endpoint)') : null,
    pu.sessionResetsAt ? 'session resets ' + t(pu.sessionResetsAt) : null,
    pu.weeklyResetsAt ? 'week resets ' + t(pu.weeklyResetsAt) : null,
    ...(pu.scoped ?? []).map(sc => sc.name + ' updated ' + ago(sc.at ?? pu.scopedAt) + (sc.live ? ' (live, from a ' + sc.name + ' session)' : ' (usage endpoint)') + (sc.resetsAt ? ', resets ' + t(sc.resetsAt) : '')),
  ].filter(Boolean).join('\n');
  return (
    <span id="s-plan-wrap" title={title}>
      plan <b id="s-plan" style={{ color, opacity: stale ? .6 : undefined }}>{parts.join(' · ')}</b>
    </span>
  );
}

export function StatusBar({ s, offline }) {
  const { cost, burn, running } = totalsOf(s);
  const spent = cost.toFixed(2);
  // click the cap to raise/lower the run budget
  const changeCap = () => {
    const cur = s ? (s.budget ?? 'unlimited') : 0;
    const v = prompt('Run budget cap (eq), or "unlimited". Spent so far: ' + spent + 'eq', String(cur));
    if (v == null) return;
    const n = parseBudget(v);
    if (n == null) return alert('Not a number: ' + v);
    send('/budget ' + n);
  };
  return (
    <div id="statusbar">
      <span>run <b id="s-run">{spent}</b>eq</span>
      <span>week <b id="s-week">{(s?.weekUsd ?? 0).toFixed(2)}</b>eq</span>
      {s && <PlanUsage usage={s.planUsage} />}
      <span>burn <b id="s-burn">{burn.toFixed(2)}</b>/min</span>
      <span>workers <b id="s-workers">{running}/{s?.workers.length ?? 0}</b></span>
      <span id="s-cap-wrap" style={{ cursor: 'pointer' }} onClick={changeCap}
        title="run budget cap: click to change (or /budget 30, /budget +10, /budget unlimited)">
        cap <b id="s-cap">{!s ? '0' : s.budget == null ? '∞' : s.budget.toFixed(0)}</b>eq
      </span>
      {s?.budget != null && cost > s.budget * 0.8 && <span id="flag-budget">!! NEAR BUDGET !!</span>}
      {s?.done && <span id="flag-done">DONE</span>}
      {offline && <span id="flag-offline">DISCONNECTED</span>}
    </div>
  );
}
