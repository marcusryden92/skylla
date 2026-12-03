// The input box: @target highlighting and autocomplete, Enter-to-allow, uploads, and
// the model/effort switcher in its corner.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { send, uploadFile } from '../api.js';
import { COLOR, sessionsOf, switchTarget, permTarget, permDetail } from '../util.js';
import { ModelMenu } from './ModelMenu.jsx';

const CHAT_PLACEHOLDER = 'message the orchestrator — prefix @w1 or @<session-id> to target a worker · Shift+Enter for a new line';

// The textarea's own text is transparent; this copy underneath colors the @target and /command.
function Mirror({ text }) {
  const at = text.match(/^@\S*/)?.[0] ?? '';
  const rest = text.slice(at.length);
  const cmd = rest.match(at ? /^(\s+)(\/\S+)/ : /^()(\/\S+)/);
  return <>
    {at && <span className="at">{at}</span>}
    {cmd ? <>{cmd[1]}<span className="slash">{cmd[2]}</span>{rest.slice(cmd[0].length)}</> : rest}
  </>;
}

export function InputBar({ s, launcher, onBrowseRuns }) {
  const [text, setText] = useState('');
  const inputRef = useRef(null);
  const mirrorRef = useRef(null);
  const fileRef = useRef(null);
  const onLauncher = !!s?.launcher;

  // --- @mention suggestions: only while typing the target ("@" + partial token, no space yet) ---
  const [sugOpen, setSugOpen] = useState(false);
  const [sugSel, setSugSel] = useState(0);
  const token = text.match(/^@(\S*)$/)?.[1].toLowerCase() ?? null;
  const matches = !sugOpen || token === null ? [] : sessionsOf(s).filter(t =>
    t.name.toLowerCase().startsWith(token) ||
    (t.sessions ?? []).some(id => id.toLowerCase().startsWith(token)));
  const sel = Math.min(sugSel, matches.length - 1);
  const change = v => { setText(v); setSugSel(0); setSugOpen(true); };
  const pick = t => {
    if (!t) return;
    setText(`@${t.name} `);
    setSugOpen(false);
    inputRef.current.focus();
  };

  // --- size: grow with the text up to max-height (CSS), then scroll; #mirror must wrap identically ---
  const [padRight, setPadRight] = useState(38); // room for the corner buttons
  const autosize = () => {
    const el = inputRef.current;
    el.style.height = 'auto';
    const max = window.innerHeight * 0.4;
    const h = el.scrollHeight + 2; // + borders
    el.style.height = Math.min(h, max) + 'px';
    el.style.overflowY = h > max ? 'auto' : 'hidden';
    mirrorRef.current.scrollTop = el.scrollTop;
  };
  useLayoutEffect(autosize, [text, padRight]);
  useEffect(() => {
    window.addEventListener('resize', autosize);
    return () => window.removeEventListener('resize', autosize);
  }, []);

  const clear = () => { setText(''); setSugOpen(false); };
  const allowTarget = permTarget(s, text); // whose permission prompt a bare Enter answers
  const submit = () => {
    if (/^\s*(@\S+\s*)?$/.test(text)) { // nothing typed: Enter = Allow
      if (allowTarget) { send('@' + allowTarget.name + ' /allow'); setText(''); }
      return;
    }
    // "/resume" or "--resume" typed in the box: open the resume list instead of
    // sending it as a message (which would start a brand-new conversation)
    if (/^\s*(\/|--)resume\s*$/i.test(text)) {
      setText('');
      if (onLauncher) launcher.runsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else if (s?.cwd) onBrowseRuns(s.cwd);
      return;
    }
    if (onLauncher) launcher.launch({ action: 'new', task: text });
    else send(text);
    clear();
  };

  const onKeyDown = e => {
    const open = matches.length > 0;
    if (open && e.key === 'ArrowDown') { e.preventDefault(); return setSugSel((sel + 1) % matches.length); }
    if (open && e.key === 'ArrowUp') { e.preventDefault(); return setSugSel((sel - 1 + matches.length) % matches.length); }
    if (open && (e.key === 'Tab' || e.key === 'Enter')) { e.preventDefault(); return pick(matches[sel]); }
    if (e.key === 'Escape') return setSugOpen(false);
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault(); // Shift+Enter inserts a newline instead
      submit();
    }
  };

  // uploads go to the @target being typed to (or the orchestrator)
  const uploadAll = files => {
    const target = text.match(/^@(\S+)/)?.[1] ?? '';
    for (const f of files) uploadFile(f, target);
  };
  const onPaste = e => {
    const files = e.clipboardData?.files;
    if (!files?.length) return;
    e.preventDefault();
    uploadAll(files);
  };

  const placeholder = onLauncher ? 'type your first task and press Enter to start a new run on ' + launcher.model
    : allowTarget ? 'Enter to allow ' + allowTarget.name + ': [' + allowTarget.perm.tool + '] ' + permDetail(allowTarget.perm.detail).slice(0, 80)
    : CHAT_PLACEHOLDER;

  return (
    <div id="inputbar">
      <div id="inputwrap">
        <div id="suggest" style={{ display: matches.length ? 'block' : 'none' }}>
          {matches.map((t, i) => (
            <div key={t.name} className={'item' + (i === sel ? ' sel' : '')}
              onMouseDown={e => { e.preventDefault(); pick(t); }}>
              <span className="tag" style={{ background: COLOR[t.color] ?? '#8b949e' }}>{t.name}</span>
              <span className="dim">{(t.sessions?.at(-1) ?? '').slice(0, 8)}</span>
              <span className="dim">{t.label} · {t.status}</span>
            </div>
          ))}
        </div>
        <div id="mirror" ref={mirrorRef} style={{ paddingRight: padRight }}><Mirror text={text} /></div>
        <textarea
          id="prompt" ref={inputRef} rows={1} autoFocus
          placeholder={placeholder}
          style={{ paddingRight: padRight }}
          value={text}
          onChange={e => change(e.target.value)}
          onScroll={e => { mirrorRef.current.scrollTop = e.target.scrollTop; }}
          onBlur={() => setSugOpen(false)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <ModelMenu
          target={switchTarget(s, text)}
          launcher={onLauncher ? launcher : null}
          onWidth={w => setPadRight(w + 38)}
        />
        <button id="attach" title="upload a file (goes to @target or orchestrator)" onClick={() => fileRef.current.click()}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
        <input
          id="fileinput" ref={fileRef} type="file" multiple hidden
          onChange={e => { uploadAll(e.target.files); e.target.value = ''; inputRef.current.focus(); }}
        />
      </div>
    </div>
  );
}
