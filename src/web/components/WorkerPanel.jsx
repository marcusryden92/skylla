// A session's tile: live meters in the header, permission prompt, output with deep
// scrollback, and the latest user message pinned once it scrolls out of view.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { getJson, send } from '../api.js';
import { COLOR, MODE_LABEL, sameList } from '../util.js';
import { useFrozenWhileSelecting, useStable, useStickToBottom } from '../hooks.js';
import { Panel } from './Panel.jsx';
import { Lines } from './Lines.jsx';

// splice the fetched buffer onto the live tail: find where the tail starts inside it
function mergeDeep(deep, cur) {
  if (!deep?.length || !cur.length) return cur;
  for (let i = deep.length - 1; i >= 0; i--) {
    if (deep[i] === cur[0] && deep[i + 1] === cur[1] && deep[i + 2] === cur[2])
      return deep.slice(0, i).concat(cur);
  }
  return cur; // live tail has rolled past the fetched window; show the tail alone
}

export function WorkerPanel({ w, rect, max, tiles, onTranscript, onDiff }) {
  const { name } = w;
  const bodyRef = useRef(null);
  const [toggled, setToggled] = useState(() => new Set()); // long messages the user expanded/minimized
  const onToggle = useCallback(k => setToggled(prev => {
    const next = new Set(prev);
    next.has(k) ? next.delete(k) : next.add(k);
    return next;
  }), []);

  // Deep scrollback: snapshots carry only a tail of each session's lines; the full
  // server-side buffer is fetched once when the user scrolls the tile to the top.
  const [deep, setDeep] = useState(null);
  const deepAsked = useRef(false);
  const keepFromBottom = useRef(null); // holds the viewport steady across the prepend
  const loadDeep = () => {
    if (deepAsked.current) return;
    deepAsked.current = true;
    getJson('/lines?name=' + encodeURIComponent(name)).then(j => {
      if (!j.ok) { deepAsked.current = false; return; }
      const body = bodyRef.current;
      if (body) keepFromBottom.current = body.scrollHeight - body.scrollTop;
      setDeep(j.lines);
    }).catch(() => { deepAsked.current = false; });
  };

  const running = w.status === 'running';
  const lines = useStable(useFrozenWhileSelecting(bodyRef, mergeDeep(deep, w.lines)), sameList);
  const trackStick = useStickToBottom(bodyRef, [lines, running, toggled]);
  useLayoutEffect(() => {
    if (keepFromBottom.current == null) return;
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight - keepFromBottom.current;
    keepFromBottom.current = null;
  }, [lines]);

  // Pin: the latest user message, shown over the top of the body once it has scrolled out of view.
  const [pin, setPin] = useState(null); // { text, top }
  const pinTarget = useRef(null);
  const updatePin = () => {
    const body = bodyRef.current;
    const users = body.querySelectorAll('.line.user');
    const last = users[users.length - 1];
    pinTarget.current = last;
    const show = !!last && last.getBoundingClientRect().top < body.getBoundingClientRect().top;
    const next = show ? { text: (last.querySelector('span') ?? last).textContent, top: body.offsetTop } : null;
    setPin(prev => prev?.text === next?.text && prev?.top === next?.top ? prev : next);
  };
  useLayoutEffect(updatePin); // after every render: new lines, a resize, a collapsed message

  const onScroll = () => {
    trackStick();
    updatePin();
    if (bodyRef.current.scrollTop < 40) loadDeep(); // reaching the top of the broadcast tail
  };

  const stalled = w.stalled && running;
  const status = stalled ? 'stalled' : w.status;
  const modeNote = w.wantMode && w.mode && w.wantMode !== w.mode
    ? ` · ${MODE_LABEL[w.mode] ?? w.mode} (no ${MODE_LABEL[w.wantMode] ?? w.wantMode})` : '';
  const info = {
    tag: name,
    tagColor: COLOR[w.color] ?? '#8b949e',
    meta: `${w.label} ${w.mult.toFixed(1)}x gen${w.generation}${modeNote}`,
    cost: `$${w.cost.toFixed(2)}`,
    ctx: `ctx ${w.contextPct}%`,
    burn: w.burn > 0 ? `$${w.burn.toFixed(2)}/m` : '',
    burnColor: w.burn > 1 ? '#f87171' : undefined,
    status,
    statusClass: status,
    ctxPct: w.contextPct,
    ctxColor: w.contextPct > 50 ? '#facc15' : '#4ade80',
  };
  const orch = name === 'orch';
  const sessionId = w.sessions?.at(-1);
  const actions = {
    copyId: () => { if (sessionId) navigator.clipboard.writeText(sessionId); },
    transcript: () => onTranscript(name),
    stop: () => send(`@${name} /stop`),
    // the orchestrator has no branch to diff and cannot be killed
    diff: orch ? null : () => onDiff(name),
    kill: orch ? null : () => { if (confirm(`Kill ${name}? Panel is removed; cost is kept.`)) send(`@${name} /kill`); },
  };
  const dead = w.status === 'done' || w.status === 'killed' || w.status === 'error';

  return (
    <Panel name={name} rect={rect} max={max} tiles={tiles} info={info} actions={actions}
      className={(orch ? 'orchp' : '') + (dead ? ' dead' : '')}>
      {w.perm && (
        <div className="permbar">
          <span className="ptext">[{w.perm.tool}] {w.perm.detail}{w.perm.more > 0 ? `  (+${w.perm.more} more)` : ''}</span>
          <button className="p-allow" onClick={() => send(`@${name} /allow`)}>Allow</button>
          <button className="p-deny" onClick={() => send(`@${name} /deny`)}>Deny</button>
        </div>
      )}
      {pin && (
        <div className="pin" style={{ top: pin.top }} title="your latest message · click to jump to it"
          onClick={() => pinTarget.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
          {pin.text}
        </div>
      )}
      <div className="body" ref={bodyRef} onScroll={onScroll}>
        <Lines lines={lines} running={running} toggled={toggled} onToggle={onToggle} />
      </div>
    </Panel>
  );
}
