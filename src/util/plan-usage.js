// Real plan usage, merged from two sources into one state.planUsage object.
// Session (5h) and week (7d) come live from the sessions' rate_limit_event (sent
// with every API call). The per-model weekly meters (e.g. fable) only exist on
// the usage endpoint, which rate-limits hard, so it is polled with backoff and
// its age is shown instead of silently going stale.
// Both functions are pure: previous planUsage in, next planUsage out.
import { modelAlias } from './models.js';

const FRESH_MS = 10 * 60_000;

// A session's rate_limit_event. model: the session that reported it. Windows
// beyond five_hour/seven_day are per-model meters (a fable session reports its
// weekly fable meter as e.g. seven_day_overage_included), so they're labelled
// with that session's model.
export function mergeRateLimit(prev, info, model) {
  const win = info.unifiedWindows ?? {};
  const pct = w => (typeof w?.utilization === 'number' ? Math.round(w.utilization * 100) : null);
  const pu = prev ?? {};
  const alias = modelAlias(model);
  let scoped = pu.scoped ?? [];
  for (const [key, w] of Object.entries(win)) {
    if (key === 'five_hour' || key === 'seven_day' || pct(w) == null) continue;
    const name = alias ?? key.replace(/_/g, ' ');
    scoped = [...scoped.filter(s => s.name !== name), { name, percent: pct(w), at: Date.now(), live: true, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null }];
  }
  return {
    ...pu,
    scoped,
    session: pct(win.five_hour) ?? pu.session ?? null,
    weekly: pct(win.seven_day) ?? pu.weekly ?? null,
    sessionResetsAt: win.five_hour?.resetsAt ? win.five_hour.resetsAt * 1000 : pu.sessionResetsAt,
    weeklyResetsAt: win.seven_day?.resetsAt ? win.seven_day.resetsAt * 1000 : pu.weeklyResetsAt,
    status: info.status ?? pu.status, // allowed | allowed_warning | rejected
    liveAt: Date.now(),
  };
}

// A successful poll of the usage endpoint (u = fetchPlanUsage() result).
export function mergeEndpointUsage(prev, u) {
  const pu = prev ?? {};
  const liveFresh = pu.liveAt && Date.now() - pu.liveAt < FRESH_MS;
  return {
    ...pu,
    // the live stream wins for session/week; the endpoint fills in when no session has run lately
    session: liveFresh ? pu.session : u.session,
    weekly: liveFresh ? pu.weekly : u.weekly,
    // endpoint values per model, unless a session reported that meter live in the last 10 min
    scoped: [
      ...(pu.scoped ?? []).filter(s => s.live && Date.now() - s.at < FRESH_MS),
      ...u.scoped
        .filter(e => !(pu.scoped ?? []).some(s => s.live && s.name === e.name && Date.now() - s.at < FRESH_MS))
        .map(e => ({ ...e, at: Date.now(), live: false })),
    ],
    ...(liveFresh ? {} : { liveAt: null, endpointAt: Date.now() }),
  };
}
