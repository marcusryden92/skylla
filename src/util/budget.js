// Budget values: a number of API-equivalent dollars, or no cap at all.
// "unlimited" (also ∞, inf, none, off) means no cap: Infinity in memory, 'unlimited' on disk
const UNLIMITED_RE = /^\s*(unlimited|∞|inf(inity)?|none|off|no ?limit)\s*$/i;

// number | Infinity, or undefined when the input is not a usable budget
export function parseBudget(v) {
  if (v === Infinity || (typeof v === 'string' && UNLIMITED_RE.test(v))) return Infinity;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export const fmtBudget = n => (Number.isFinite(n) ? `${n}eq` : 'unlimited');
