// Model names: aliases, the orchestrator's escalation ladder, and the usage governor.
import { MODEL_ALIASES } from '../orchestrator.js';

// rungs the orchestrator climbs in auto mode (--orch-model auto)
export const ORCH_LADDER = ['sonnet', 'opus', 'fable'];

// alias of a full model id, e.g. 'claude-opus-5-5[1m]' -> 'opus'; undefined when unknown
export const modelAlias = model =>
  Object.entries(MODEL_ALIASES).find(([, id]) => String(model ?? '').startsWith(id))?.[0];

// governor: respect the real Max-plan meters when picking models.
// Returns the alias it would pick; callers treat that as advice, not an override.
const TIERS = ['haiku', 'sonnet', 'opus', 'fable'];
export function governedModel(alias, planUsage) {
  const pu = planUsage;
  if (!pu || !TIERS.includes(alias)) return alias;
  let a = alias;
  if ((pu.session ?? 0) >= 85 && TIERS.indexOf(a) > 0) a = TIERS[TIERS.indexOf(a) - 1];
  const fablePct = pu.scoped?.find(s => s.name.includes('fable'))?.percent ?? 0;
  if (a === 'fable' && fablePct >= 90) a = 'opus';
  return a;
}
