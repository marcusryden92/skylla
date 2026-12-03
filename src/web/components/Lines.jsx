// A session's output, line by line: directives, user messages, tool calls, fenced code, markdown-lite.
import { memo } from 'react';
import { NBSP } from '../util.js';

// split `s` on a /g regex with one capture group; matches go through `wrap`
function splitOn(s, re, wrap) {
  const out = [];
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(wrap(m[1]));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
// **bold** first, then `code` inside and around it ("**use `foo` here**" is common)
function inline(s) {
  let key = 0;
  const code = t => splitOn(t, /`([^`]+)`/g, c => <span key={key++} className="mdcode">{c}</span>);
  return splitOn(s, /\*\*([^*]+)\*\*/g, t => <b key={key++}>{code(t)}</b>)
    .flatMap(part => typeof part === 'string' ? code(part) : [part]);
}

// markdown-lite: enough to make Claude's habitual **bold**, `code`, # headings and bullets readable
export function Md({ text }) {
  const head = text.match(/^#{1,4}\s+(.*)$/);
  if (head) return <span className="mdhead">{inline(head[1])}</span>;
  return inline(text.replace(/^[-*]\s+/, '• '));
}

// @@DIRECTIVE line. Long ones (spawn prompts, plans) start collapsed to a summary:
// name · model · first words of the prompt/summary, with a chevron to expand.
function Directive({ kind, args, toggled, onToggle }) {
  const tag = <span className="cmdname">@@{kind}</span>;
  if (args.length <= 160) return <div className="line cmd">{tag} <span className="cmdargs">{args}</span></div>;
  const k = 'c' + args.length + '_' + args.slice(0, 40).replace(/[^a-zA-Z0-9]/g, '');
  const open = toggled.has(k);
  let body;
  if (open) body = <span className="cmdargs">{args}</span>;
  else {
    let j = null;
    try { j = JSON.parse(args); } catch { /* not JSON: summarize the raw text */ }
    const who = j ? [j.name, j.model].filter(Boolean).join(' · ') : '';
    const what = j ? (j.prompt ?? j.summary ?? j.reason ?? '') : args;
    const extra = j?.workers?.length ? j.workers.length + ' worker' + (j.workers.length === 1 ? '' : 's') + ' · ' : '';
    body = <>
      {who && <><span className="cmdmeta">{who}</span> · </>}
      <span className="cmdargs">{extra + String(what).replace(/\s+/g, ' ')}</span>
    </>;
  }
  return (
    <div className={'line cmd long' + (open ? '' : ' collapsed')}>
      <button className="msgtoggle" title={open ? 'collapse' : 'expand'} onClick={() => onToggle(k)}>{open ? '▾' : '▸'}</button>
      <span className="cmdbody">{tag} {body}</span>
    </div>
  );
}

// `toggled` holds the keys of messages the user clicked: a long user message is then
// minimized, a long directive expanded.
const Line = memo(function Line({ text: l, toggled, onToggle }) {
  const d = l.match(/^@@(SPAWN|SEND|KILL|DONE|ESCALATE|HANDOFF|PLAN)\s*([\s\S]*)$/);
  if (d) return <Directive kind={d[1]} args={d[2]} toggled={toggled} onToggle={onToggle} />;
  if (l.startsWith('> ')) {
    const body = l.slice(2);
    const chunky = body.length > 240 || body.includes('\n');
    if (!chunky) return <div className="line user">&gt; {body}</div>;
    const k = 'u' + body.length + '_' + body.slice(0, 24).replace(/[^a-zA-Z0-9]/g, '');
    const collapsed = toggled.has(k);
    const shown = collapsed ? body.split('\n')[0].slice(0, 160) + ' …' : body;
    return (
      <div className="line user chunky">
        <button className="msgtoggle" onClick={() => onToggle(k)}>{collapsed ? '+' : '−'}</button>
        <span>&gt; {shown}</span>
      </div>
    );
  }
  if (l.startsWith('[skylla]') || l.startsWith('---')) return <div className="line sys">{l}</div>;
  if (l.startsWith('⇠')) return <div className="line res">{l}</div>;
  const t = l.match(/^(\[[A-Za-z][^\]]*\])\s?([\s\S]*)$/); // "[ToolName] args"
  if (t) return <div className="line tool"><span className="tname">{t[1]}</span> {t[2]}</div>;
  return <div className="line">{l ? <Md text={l} /> : NBSP}</div>;
});

export const Lines = memo(function Lines({ lines, running, toggled, onToggle }) {
  // stateful walk: fenced ``` blocks get code styling
  let fence = false;
  const rows = lines.map((l, i) => {
    if (/^\s*```/.test(l)) {
      // a line with a matched pair (```sql ...```) opens and closes on the spot: no toggle,
      // so one inline fence can't swallow the rest of the conversation as a code block
      if ((l.match(/```/g) ?? []).length % 2 === 1) fence = !fence;
      return <div key={i} className="line fenceline">{l}</div>;
    }
    if (fence && l.startsWith('> ')) fence = false; // user prompts are outside any fence: a stray ``` left it open
    return fence
      ? <div key={i} className="line codeblock">{l || NBSP}</div>
      : <Line key={i} text={l} toggled={toggled} onToggle={onToggle} />;
  });
  return <>{rows}{running && <div className="thinking"><i /><i /><i /></div>}</>;
});
