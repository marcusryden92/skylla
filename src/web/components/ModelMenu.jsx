// Model / effort switcher (button left of the paperclip). Acts on the @target typed in
// the input (or the orchestrator); on the start screen it picks them for the new run instead.
import { useLayoutEffect, useRef, useState } from 'react';
import { send } from '../api.js';
import { useDocumentEvent, useOutside } from '../hooks.js';

const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// target: the session to switch (null: none); launcher: the start-screen settings while it shows
export function ModelMenu({ target, launcher, onWidth }) {
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState(false); // handoff to a fresh session instead of keeping the conversation
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const model = launcher ? launcher.model : target?.label;
  const effort = launcher ? launcher.effort : target?.effort;
  const hidden = !launcher && !target;
  const label = hidden ? '' : (model ?? '?') + (effort ? ' · ' + effort : '') + ' ▾';

  // tell the input how much room the button takes, so typed text stays clear of it
  useLayoutEffect(() => {
    onWidth(hidden ? 0 : btnRef.current.offsetWidth + 8);
  }, [label]);

  useOutside('mousedown', [menuRef, btnRef], () => setOpen(false), open);
  useDocumentEvent('keydown', e => { if (e.key === 'Escape') setOpen(false); }, open);

  const pick = (kind, v) => {
    setOpen(false);
    if (launcher) {
      if (kind === 'model') launcher.setModel(v);
      else launcher.setEffort(launcher.effort === v ? null : v); // click again = back to default
      return;
    }
    if (!target) return;
    const cmd = kind === 'model' ? (fresh ? '/handoff ' : '/model ') + v : '/effort ' + v;
    send('@' + target.name + ' ' + cmd);
  };
  const options = (list, cur, kind) => list.map(v => (
    <button key={v} className={'mm-opt' + (v === cur ? ' cur' : '')} onClick={() => pick(kind, v)}>{v}</button>
  ));

  return <>
    <button
      id="modelbtn" ref={btnRef} hidden={hidden}
      className={open ? 'open' : undefined}
      title="switch model / effort for the targeted session"
      onMouseDown={e => e.preventDefault()} // keep focus in the input
      onClick={() => setOpen(!open)}
    >{label}</button>
    {open && !hidden && (
      <div id="modelmenu" ref={menuRef}>
        <div className="mm-title">{launcher ? 'New run' : `${target.name} · ${target.label ?? '?'}`}</div>
        <div className="mm-sec">Model</div>
        <div className="mm-row">{options(launcher ? [...MODELS.slice(1), 'auto'] : MODELS, model, 'model')}</div>
        {!launcher && (
          <label>
            <input type="checkbox" checked={fresh} onChange={e => setFresh(e.target.checked)} />
            fresh session (handoff) instead of keeping the conversation
          </label>
        )}
        <div className="mm-sec">Effort</div>
        <div className="mm-row">{options(EFFORTS, effort, 'effort')}</div>
        {!launcher && <div className="mm-hint">Effort reopens the same session; the conversation is kept.</div>}
      </div>
    )}
  </>;
}
