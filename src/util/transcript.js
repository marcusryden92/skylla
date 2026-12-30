// Claude's own session transcripts: ~/.claude/projects/<cwd, dashed>/<session>.jsonl
import { existsSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { usageTokens, toolResultText, shellPreview, summarizeInput } from './stream.js';

export const transcriptFile = (cwd, sessionId) =>
  join(homedir(), '.claude', 'projects', String(cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);

// Raw tail of the newest session that has a transcript on disk; null when none does.
export function readTranscript(cwd, sessionIds, maxLines = 3000) {
  for (const id of [...sessionIds].reverse()) {
    const f = transcriptFile(cwd, id);
    if (existsSync(f)) return readFileSync(f, 'utf8').trim().split('\n').slice(-maxLines).join('\n');
  }
  return null;
}

// last `maxBytes` of a file as text, starting at a line boundary
function readTail(file, maxBytes) {
  const size = statSync(file).size;
  const len = Math.min(size, maxBytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  const text = buf.toString('utf8');
  return len < size ? text.slice(text.indexOf('\n') + 1) : text; // drop the partial first line
}

// harness-internal user turns (<task-notification>, <system-reminder>, ...) aren't the user's words
const internal = t => /^\s*<[a-z-]+>/.test(t);

// Rebuild panel lines from a session's transcript, in the same format the live
// stream produces. Only the tail of the file is read. Returns
// { lines, contextTokens } (contextTokens null when no reply carried usage),
// or null when the file is missing or unreadable.
export function readHistory(cwd, sessionId) {
  const file = transcriptFile(cwd, sessionId);
  if (!existsSync(file)) return null;
  let text = '';
  try { text = readTail(file, 4 * 1024 * 1024); } catch { return null; }
  const tools = new Map();
  const out = [];
  let ctx = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    // restore the context meter from the last reply's usage (as onEvent does live)
    if (e.type === 'system' && e.subtype === 'compact_boundary') ctx = 0;
    if (e.type === 'assistant' && !e.isSidechain && e.message?.usage) ctx = usageTokens(e.message.usage);
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isSidechain || e.isMeta) continue;
    const content = e.message?.content;
    if (typeof content === 'string') { if (e.type === 'user' && !internal(content)) out.push(`> ${content}`); continue; }
    for (const b of content ?? []) {
      if (e.type === 'assistant' && b.type === 'text' && b.text) out.push(...b.text.split('\n'));
      else if (e.type === 'assistant' && b.type === 'tool_use') {
        out.push(`[${b.name}] ${summarizeInput(b.input, cwd)}`);
        tools.set(b.id, b.name);
      } else if (e.type === 'user' && b.type === 'text' && b.text && !internal(b.text)) out.push(`> ${b.text}`);
      else if (e.type === 'user' && b.type === 'tool_result' && /^(Bash|PowerShell)$/.test(tools.get(b.tool_use_id) ?? '')) {
        const r = toolResultText(b);
        if (r) out.push(shellPreview(r));
      }
    }
  }
  return { lines: out, contextTokens: ctx };
}

// messages skylla itself sends; never a useful title
const AUTOMATED = /^(No initial task given|\[system\]|\[w\d+ report\]|You are (resuming|taking over))/;

// The first thing the user actually asked, from the orchestrator's saved
// transcript (runs from before titles were recorded in the manifest).
export function firstUserMessage(cwd, sessionId) {
  if (!cwd || !sessionId) return '';
  const file = transcriptFile(cwd, sessionId);
  if (!existsSync(file)) return '';
  // only the head is needed; transcripts can be many MB
  const buf = Buffer.alloc(256 * 1024);
  let n = 0;
  try { const fd = openSync(file, 'r'); n = readSync(fd, buf, 0, buf.length, 0); closeSync(fd); } catch { return ''; }
  for (const line of buf.toString('utf8', 0, n).split('\n')) {
    if (!line.includes('"type":"user"')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; } // last line may be cut off
    const c = e.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x.type === 'text').map(x => x.text).join(' ') : '';
    if (text && !AUTOMATED.test(text.trim())) return text;
  }
  return '';
}
