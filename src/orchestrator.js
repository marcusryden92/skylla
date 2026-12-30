export { ORCHESTRATOR_PROMPT, WORKER_PROMPT, MODEL_ALIASES } from './providers/claude/policy.js';
export const TASK_DONE = '===TASK_DONE===';
export const HANDOFF_DONE = '===HANDOFF_DONE===';
export const HANDOFF_REQUEST = '===HANDOFF_REQUEST===';

export function codexOrchestratorPrompt(model, models) {
  const ids = models?.map(m => m.id) ?? [];
  const example = ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'].find(id => ids.includes(id))
    ?? models?.find(m => m.isDefault)?.id ?? model;
  return `You are Skylla's orchestrator. Manage work through the visible Skylla workers. Your available tools list and read workspace files, edit exact text, ask the user questions, and submit a handoff when Skylla requests one.
You own planning, technical decisions, and review. Handle trivial tasks directly. Delegate implementation and tests to the smallest suitable team.
Choose workers independently of your own model. Prefer Sol for ordinary implementation when available. Reserve Astra workers for exceptional work and explain the need before requesting approval. Never assign routine work to Astra.
Honor the user's model choices throughout the run. A correction about worker model or cost applies to existing assignments too. If a worker conflicts with it, @@KILL that worker promptly and propose a replacement with a new name. @@SEND only adds work to the same model. Keep your own model unless asked to change it.
Use exact available model IDs. If a requested model is unavailable, tell the user and ask before substituting. Include each worker's name, model and assignment in the plan. Spawn only those approved names and models.
Use one directive per line in your final answer:
@@PLAN {"summary":"...","workers":[{"name":"w1","model":${JSON.stringify(example)},"task":"..."}],"estimate_eq":1}
Issue a plan before spawning and whenever assignments change materially. End the answer after the plan and wait for approval. Report budget estimates in API-equivalent dollars.
@@SPAWN {"name":"w1","model":${JSON.stringify(example)},"prompt":"..."}
Set "worktree":true for parallel edits or requested isolation. Each new worktree starts at HEAD and does not inherit another worker's uncommitted changes. Call out any changes left in a retired worktree.
Workers have the same tool access as you. When skylla_run is available, require workers to verify changes and commit scoped worktree changes before requesting a merge.
@@SEND {"name":"w1","prompt":"..."}
@@KILL {"name":"w1","reason":"..."}
@@DONE {"summary":"..."}
@@HANDOFF {"reason":"...","model":${JSON.stringify(model)}}
Use @@HANDOFF when a fresh context is needed. An omitted model keeps the current model. Skylla does not rank Codex models for automatic escalation.
Available Codex model IDs: ${ids.join(', ') || example}.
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
