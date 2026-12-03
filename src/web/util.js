// Small pure helpers shared by the dashboard's components.
export const COLOR = {
  cyan: '#22d3ee', green: '#4ade80', yellow: '#facc15',
  magenta: '#e879c9', blue: '#60a5fa', red: '#f87171', white: '#e5e7eb',
};
export const NBSP = ' '; // keeps an empty line one row tall

export function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : Math.round(m / 60) + 'h ago';
}

// every session in a snapshot, orchestrator first: the tiles, and the valid @targets
export const sessionsOf = s => s ? [...(s.orchestrator ? [s.orchestrator] : []), ...s.workers] : [];

export function totalsOf(s) {
  const all = sessionsOf(s);
  return {
    cost: all.reduce((a, w) => a + w.cost, 0),
    burn: all.reduce((a, w) => a + w.burn, 0),
    running: (s?.workers ?? []).filter(w => w.status === 'running').length,
  };
}

// The session the model/effort switcher acts on: the @target typed in the input, else the orchestrator.
export function switchTarget(s, text) {
  if (!s || s.launcher) return null;
  const m = text.match(/^@(\S+)/);
  if (m) {
    const tok = m[1].toLowerCase();
    const t = sessionsOf(s).find(t => t.name.toLowerCase() === tok || (t.sessions ?? []).some(id => id.toLowerCase().startsWith(tok)));
    if (t) return t;
  }
  return s.orchestrator ?? null;
}

// Which pending permission prompt Enter would answer: the @target's, else the first panel's.
export function permTarget(s, text) {
  if (!s || s.launcher) return null;
  if (/^@\S+/.test(text)) { const t = switchTarget(s, text); return t?.perm ? t : null; } // explicit target: only that one
  return sessionsOf(s).find(w => w.perm) ?? null;
}

// '{"command":"npm test"}' -> 'npm test' (detail is a truncated JSON dump)
export function permDetail(d) {
  const m = String(d).match(/"(?:command|file_path|url|pattern)":"((?:[^"\\]|\\.)*)/);
  return (m ? m[1].replace(/\\"/g, '"') : String(d)).replace(/\s+/g, ' ');
}

export const MODE_LABEL = { manual: 'ask all', acceptEdits: 'accept edits', auto: 'auto', bypassPermissions: 'bypass' };
export const BYPASS_WARNING = 'Bypass mode: every session runs any tool without asking (skylla\'s git guards still apply). Continue?';

// a number >= 0, or the string 'unlimited' (also ∞/inf/none/off); null when invalid
export function parseBudget(v) {
  v = String(v).trim();
  if (/^(unlimited|∞|inf(inity)?|none|off|no ?limit)$/i.test(v)) return 'unlimited';
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  return parseFloat(v);
}

export const sameList = (a, b, same = Object.is) =>
  a === b || (a.length === b.length && a.every((x, i) => same(x, b[i])));
