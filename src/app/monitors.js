// Background watchers: real plan usage and the stall watchdog.
import { fetchPlanUsage } from '../usage.js';
import { mergeRateLimit, mergeEndpointUsage } from '../util/plan-usage.js';
import { state, rerender, sysToOrch } from './context.js';

// Real plan usage: live from each session's rate_limit_event, plus a polled
// usage endpoint for the per-model meters (merge rules: util/plan-usage.js).
export function applyRateLimit(info, worker) {
  if (state.launcher || state.provider !== worker.provider ||
      (state.orchestrator !== worker && !state.workers.includes(worker))) return;
  state.planUsage = worker.provider === 'openai'
    ? { provider: 'openai', windows: info, liveAt: Date.now() }
    : mergeRateLimit(state.planUsage, info, worker.model);
  rerender();
}
let usageMonitor;
let watchdog;
export function startMonitors() {
  watchdog ??= setInterval(checkStalls, 30_000).unref();
  clearTimeout(usageMonitor?.timer);
  const monitor = usageMonitor = { provider: state.provider, backoff: 0 };
  state.planUsage = null;
  if (state.launcher) return;
  async function refresh() {
    let minutes = 2;
    if (monitor.provider === 'openai') {
      const worker = state.orchestrator;
      const session = worker?.session;
      if (!worker?.ready) minutes = 5 / 60;
      else {
        const before = state.planUsage;
        const windows = await session.readRateLimits().catch(() => null);
        if (usageMonitor === monitor && worker.session === session && state.planUsage === before && windows)
          applyRateLimit(windows, worker);
      }
    } else {
      const u = await fetchPlanUsage();
      if (usageMonitor !== monitor) return;
      if (u && !u.error) {
        monitor.backoff = 0;
        state.planUsage = mergeEndpointUsage(state.planUsage, u);
        rerender();
      } else if (u?.error === 429) {
        monitor.backoff = Math.min(monitor.backoff + 1, 4);
        minutes = Math.min(2 ** monitor.backoff * 2, 30);
      }
    }
    if (usageMonitor === monitor) monitor.timer = setTimeout(refresh, minutes * 60_000).unref();
  }
  refresh();
}

// stall watchdog: a "running" session with no stream events for a while needs eyes on it
const STALL_MS = 4 * 60_000;
function checkStalls() {
  for (const w of [state.orchestrator, ...state.workers]) {
    if (!w?.active || w.status !== 'running' || !w.lastActivity) continue;
    const idle = Date.now() - w.lastActivity;
    if (idle >= STALL_MS && !w.stallFlagged) {
      w.stallFlagged = true;
      w.pushLine(`[skylla] STALLED? no activity for ${Math.round(idle / 60_000)}m`);
      if (w !== state.orchestrator)
        sysToOrch(`${w.name} has produced no output for ${Math.round(idle / 60_000)} minutes while running. It may be hung or waiting on something. @@SEND a nudge or @@KILL it.`);
      rerender();
    } else if (idle < STALL_MS) {
      w.stallFlagged = false;
    }
  }
}
