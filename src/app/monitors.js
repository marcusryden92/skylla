// Background watchers: real plan usage and the stall watchdog.
import { fetchPlanUsage } from '../usage.js';
import { mergeRateLimit, mergeEndpointUsage } from '../util/plan-usage.js';
import { state, rerender, sysToOrch } from './context.js';

// Real plan usage: live from each session's rate_limit_event, plus a polled
// usage endpoint for the per-model meters (merge rules: util/plan-usage.js).
export function applyRateLimit(info, model) {
  state.planUsage = mergeRateLimit(state.planUsage, info, model);
  rerender();
}

let usageBackoff = 0;
async function refreshPlanUsage() {
  const u = await fetchPlanUsage();
  if (u && !u.error) {
    usageBackoff = 0;
    state.planUsage = mergeEndpointUsage(state.planUsage, u);
    rerender();
  } else if (u?.error === 429) {
    usageBackoff = Math.min(usageBackoff + 1, 4);
  }
  // 2 min normally; 4/8/16/30 min while rate limited
  const next = u?.error === 429 ? Math.min(2 ** usageBackoff * 2, 30) : 2;
  setTimeout(refreshPlanUsage, next * 60_000).unref();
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

export function startMonitors() {
  refreshPlanUsage();
  setInterval(checkStalls, 30_000).unref();
}
