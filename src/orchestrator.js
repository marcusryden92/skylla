export { ORCHESTRATOR_PROMPT, WORKER_PROMPT, MODEL_ALIASES } from './providers/claude/policy.js';

// Parse @@DIRECTIVE {json} lines out of orchestrator text.
export function parseDirectives(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^@@(SPAWN|SEND|KILL|DONE|ESCALATE|HANDOFF|PLAN)\s+(\{.*\})\s*$/);
    if (!m) continue;
    try { out.push({ ...JSON.parse(m[2]), kind: m[1] }); } // kind last: the payload must not override the directive verb
    catch { out.push({ kind: 'PARSE_ERROR', raw: line }); }
  }
  return out;
}
