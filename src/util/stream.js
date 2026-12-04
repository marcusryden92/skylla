// Helpers for reading claude's stream-json events and saved transcripts:
// both carry the same message shapes, so the panel renders them the same way.

// context size after a reply = everything that was sent as input
export const usageTokens = u =>
  (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);

// a tool_result block's content is a string or a list of { text } parts
export const toolResultText = block =>
  (typeof block.content === 'string'
    ? block.content
    : (block.content ?? []).map(c => c.text ?? '').join('\n')).trim();

// panel line for shell output: first two lines, capped
export const shellPreview = out => `⇠ ${out.split('\n').slice(0, 2).join(' · ').slice(0, 160)}`;

// AskUserQuestion input -> [{ question, header, multiSelect, options: [{ label, description }] }]
export const askQuestions = input =>
  (Array.isArray(input?.questions) ? input.questions : []).map(q => ({
    question: String(q?.question ?? ''),
    header: String(q?.header ?? ''),
    multiSelect: !!q?.multiSelect,
    options: (Array.isArray(q?.options) ? q.options : []).map(o => ({
      label: String(o?.label ?? ''), description: String(o?.description ?? ''),
    })),
  }));

// AskUserQuestion as panel lines: each question, then its numbered options
export function questionLines(input) {
  const out = [];
  for (const q of askQuestions(input)) {
    out.push(`[AskUserQuestion] ${q.header ? `(${q.header}) ` : ''}${q.question}${q.multiSelect ? '  (pick any)' : ''}`);
    q.options.forEach((o, i) => out.push(`   ${i + 1}. ${o.label}${o.description ? ` - ${o.description}` : ''}`));
  }
  return out;
}

// One readable line per tool call instead of a JSON dump.
export function summarizeInput(input, cwd, max = 100) {
  if (!input) return '';
  if (Array.isArray(input.questions)) { // AskUserQuestion: the question, not its JSON
    const qs = askQuestions(input);
    return (qs[0]?.question ?? '').slice(0, Math.max(max, 160)) + (qs.length > 1 ? `  (+${qs.length - 1} more)` : '');
  }
  let s = input.command ?? input.file_path ?? input.notebook_path ?? input.pattern
       ?? input.url ?? input.query ?? input.description ?? input.prompt ?? '';
  if (!s) { // unknown tool: show its first field compactly
    const k = Object.keys(input)[0];
    if (k) s = `${k}: ${typeof input[k] === 'string' ? input[k] : JSON.stringify(input[k])}`;
  }
  s = String(s).replace(/\s+/g, ' ').trim();
  // project-relative paths read far better than C:\Users\...\project\...
  if (cwd && s.toLowerCase().startsWith(String(cwd).toLowerCase())) {
    s = s.slice(String(cwd).length).replace(/^[\\/]/, '');
  }
  return s.slice(0, max);
}
