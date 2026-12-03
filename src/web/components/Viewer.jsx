// Viewer overlay: a session's full transcript, or a worker's branch diff with Merge / Discard.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getJson, postJson } from '../api.js';
import { NBSP } from '../util.js';
import { Md } from './Lines.jsx';

// the session's JSONL transcript -> one block per message / tool call / result
function transcriptBlocks(text) {
  const out = [];
  const add = (className, ...children) => out.push(<div key={out.length} className={className}>{children}</div>);
  for (const ln of text.split('\n')) {
    let ev; try { ev = JSON.parse(ln); } catch { continue; }
    if (ev.type === 'user') {
      const c = ev.message?.content;
      if (typeof c === 'string') add('t-user', '> ', <Md key="md" text={c} />);
      else for (const b of c ?? []) {
        if (b.type === 'text') add('t-user', '> ', <Md key="md" text={b.text ?? ''} />);
        else if (b.type === 'tool_result') {
          const txt = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
          add('t-res', '⇠ ' + String(txt).slice(0, 400));
        }
      }
    } else if (ev.type === 'assistant') {
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'text' && b.text) add(undefined, <Md key="md" text={b.text} />);
        else if (b.type === 'tool_use') add('t-tool', `[${b.name}] ${JSON.stringify(b.input ?? {}).slice(0, 300)}`);
      }
    } else if (ev.type === 'result') {
      add('t-res', `— result: $${ev.total_cost_usd ?? '?'} ${ev.is_error ? '(error)' : ''}`);
    }
  }
  return out.length ? out : '(empty)';
}

function diffLines(text) {
  return text.split('\n').map((l, i) => {
    const cls = l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') ? 'd-file'
      : l.startsWith('@@') ? 'd-hunk'
      : l.startsWith('+') ? 'd-add'
      : l.startsWith('-') ? 'd-del' : '';
    return <div key={i} className={cls}>{l || NBSP}</div>;
  });
}

// view: { kind: 'transcript' | 'diff', name }
export function Viewer({ view, onClose }) {
  const { kind, name } = view;
  const bodyRef = useRef(null);
  const [content, setContent] = useState('loading...');
  const [canMerge, setCanMerge] = useState(false); // a loaded diff offers Merge / Discard until one is used

  useEffect(() => {
    let stale = false;
    setContent('loading...');
    setCanMerge(false);
    getJson(`/${kind}?name=${encodeURIComponent(name)}`).then(r => {
      if (stale) return;
      if (!r.ok) return setContent(r.text);
      setContent(kind === 'diff' ? diffLines(r.text) : transcriptBlocks(r.text));
      setCanMerge(kind === 'diff');
    });
    return () => { stale = true; };
  }, [kind, name]);

  // a transcript opens at its end
  useLayoutEffect(() => {
    if (kind === 'transcript') bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [kind, content]);

  const finish = async (action, question) => {
    if (!confirm(question)) return;
    const m = await postJson(`/${action}?name=${encodeURIComponent(name)}`);
    setContent(<div className={m.ok ? 'd-add' : 'd-del'}>{m.text}</div>);
    setCanMerge(false);
  };

  return (
    <div id="viewer">
      <div id="viewer-box">
        <div id="viewer-head">
          <b id="viewer-title">{kind === 'diff' ? `${name} — branch diff (skylla/${name})` : `${name} — transcript`}</b>
          <span className="spacer" />
          <span id="viewer-actions">
            {canMerge && <>
              <button onClick={() => finish('merge', `Merge skylla/${name} into the main working tree?`)}>Merge</button>
              <button onClick={() => finish('discard', `Discard branch skylla/${name} and its worktree? This deletes the worker's changes.`)}>Discard</button>
            </>}
          </span>
          <button id="viewer-close" onClick={onClose}>Close</button>
        </div>
        <div id="viewer-body" ref={bodyRef}>{content}</div>
      </div>
    </div>
  );
}
