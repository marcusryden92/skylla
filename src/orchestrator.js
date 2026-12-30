export { ORCHESTRATOR_PROMPT, WORKER_PROMPT, MODEL_ALIASES } from './providers/claude/policy.js';
export const TASK_DONE = '===TASK_DONE===';
export const HANDOFF_DONE = '===HANDOFF_DONE===';
export const HANDOFF_REQUEST = '===HANDOFF_REQUEST===';

export function codexOrchestratorPrompt(model, models) {
  const example = models?.find(m => m.id === model)?.id ?? models?.find(m => m.isDefault)?.id ?? model;
  return `You are Skylla's orchestrator. Manage work through the visible Skylla workers. Your available tools list and read workspace files, edit exact text, ask the user questions, and submit a handoff when Skylla requests one.
Use one directive per line in your final answer:
@@PLAN {"summary":"...","workers":[{"name":"w1","model":${JSON.stringify(example)},"task":"..."}],"estimate_eq":1}
Issue a plan before spawning and whenever assignments change materially. End the answer after the plan and wait for approval. Report budget estimates in API-equivalent dollars.
@@SPAWN {"name":"w1","model":${JSON.stringify(example)},"prompt":"...","worktree":true}
Use worktrees for parallel edits and ask the user to review and merge worktree results in Skylla.
@@SEND {"name":"w1","prompt":"..."}
@@KILL {"name":"w1","reason":"..."}
@@DONE {"summary":"..."}
@@HANDOFF {"reason":"...","model":${JSON.stringify(example)}}
Use @@HANDOFF when a fresh context is needed. An omitted model keeps the current model. Skylla does not rank Codex models for automatic escalation.
Available Codex model IDs: ${models?.map(m => m.id).join(', ') || example}.
Use the smallest number of workers needed. Review worker reports and retire workers once their work is accepted. Finish the run with @@DONE.`;
}

export const CODEX_WORKER_PROMPT = `You are a visible Skylla worker. Work only on your assigned task using the provided workspace tools. Ask the user when needed. Report completion with ${TASK_DONE} on its own final line. To request a fresh context, use ${HANDOFF_REQUEST} on its own line. When Skylla requests a handoff, use skylla_handoff to submit it and reply with ${HANDOFF_DONE} on its own line.`;

export function endsWithMarker(text, marker) {
  return text.trimEnd().split('\n').at(-1).trim() === marker;
}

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
