// Per-MTok USD rates. Used for burn-rate math and the cost-multiplier display.
// Actual spend comes from claude's own total_cost_usd; this table is for intuition.
// Adjust rates here if they drift from the official price list.
export const PRICING = {
  'claude-fable-5-2':   { input: 8,    output: 40,  label: 'fable' },
  'claude-opus-5-5':    { input: 4,    output: 20,  label: 'opus' },
  'claude-sonnet-5-5':  { input: 2,    output: 10,  label: 'sonnet' },
  'claude-haiku-5-5':   { input: 0.10, output: 0.50, label: 'haiku' },
  'claude-fable-5':     { input: 10,   output: 50,  label: 'fable' },  // legacy
  'claude-opus-4-6':    { input: 5,    output: 25,  label: 'opus' },   // legacy
  'claude-sonnet-4-6':  { input: 3,    output: 15,  label: 'sonnet' }, // legacy
  'claude-haiku-4-5':   { input: 1,    output: 5,   label: 'haiku' },  // legacy
};

export const BASELINE = 'claude-sonnet-5-5'; // multiplier shown relative to sonnet

export function resolvePricing(model) {
  if (!model) return null;
  // longest key first, prefix matches before reverse matches: 'claude-fable-5'
  // must hit its own entry, not 'claude-fable-5-2' (and vice versa)
  const keys = Object.keys(PRICING).sort((a, b) => b.length - a.length);
  const key = keys.find(k => model.startsWith(k)) ?? keys.find(k => k.startsWith(model));
  return key ? { key, ...PRICING[key] } : null;
}

export function multiplier(model) {
  const p = resolvePricing(model);
  if (!p) return 1;
  const base = PRICING[BASELINE];
  return ((p.input + p.output) / (base.input + base.output));
}

export function contextLimitFor(model) {
  return model?.includes('fable') || model?.includes('[1m]') ? 1_000_000 : 200_000;
}
