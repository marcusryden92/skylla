// Synthetic tiles: the shared shell console (::shell) and git history (::git).
import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { getJson } from '../api.js';
import { COLOR, sameList } from '../util.js';
import { useFrozenWhileSelecting, useStable, useStickToBottom } from '../hooks.js';
import { Panel } from './Panel.jsx';

const sameEntry = (a, b) => a.ts === b.ts && a.w === b.w && a.cmd === b.cmd && a.out === b.out;

const ShellLog = memo(function ShellLog({ log }) {
  if (!log.length) return <div className="sh-out">(no shell commands yet)</div>;
  return log.map((e, i) => (
    <Fragment key={i}>
      <div className="sh-cmd">
        <span className="tag" style={{ background: COLOR[e.color] ?? '#8b949e' }}>{e.w}</span>{' '}
        <span className="dollar">$</span> {e.cmd}
      </div>
      {e.out && <div className="sh-out">{e.out}</div>}
    </Fragment>
  ));
});

// every Bash command + output of the run, color-tagged by session
export function ShellPanel({ log, rect, max, tiles }) {
  const bodyRef = useRef(null);
  const shown = useStable(useFrozenWhileSelecting(bodyRef, log), (a, b) => sameList(a, b, sameEntry));
  const trackStick = useStickToBottom(bodyRef, [shown]);
  const info = { tag: 'shell', tagColor: '#8b949e', meta: `${log.length} commands`, status: 'live' };
  return (
    <Panel name="::shell" rect={rect} max={max} tiles={tiles} info={info}>
      <div className="body" ref={bodyRef} onScroll={trackStick}><ShellLog log={shown} /></div>
    </Panel>
  );
}

// git colors each graph lane with ANSI SGR codes (--color=always); map them to the dashboard palette
const ANSI_COLORS = {
  31: '#f87171', 32: '#4ade80', 33: '#facc15', 34: 'var(--link)', 35: '#d2a8ff', 36: '#56d4dd', 37: '#e6edf3',
  91: '#ff7b72', 92: '#7ee787', 93: '#f8e16c', 94: '#79c0ff', 95: '#e2c5ff', 96: '#76e3ea', 97: '#f0f6fc',
};
const stripAnsi = s => s.replace(/\x1b\[[0-9;]*m/g, '');
function ansi(s) {
  const parts = s.split(/\x1b\[([0-9;]*)m/);
  const out = [];
  let color = null;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) { // literal text between SGR codes
      if (parts[i]) out.push(color ? <span key={i} style={{ color }}>{parts[i]}</span> : parts[i]);
    } else {
      const codes = parts[i].split(';').filter(Boolean).map(Number);
      if (!codes.length || codes.includes(0)) color = null;
      for (const c of codes) if (ANSI_COLORS[c]) color = ANSI_COLORS[c];
    }
  }
  return out;
}

function GitLine({ line }) {
  const parts = line.split('\x1f'); // graph art \x1f hash \x1f refs \x1f subject \x1f author+date
  if (parts.length < 5) return <div className="git-line git-graph">{ansi(line)}</div>;
  const refs = stripAnsi(parts[2]).trim();
  return (
    <div className="git-line">
      <span className="git-graph">{ansi(parts[0])}</span>
      <span className="git-hash">{stripAnsi(parts[1])}</span>{' '}
      {refs && <><span className="git-ref">{refs}</span>{' '}</>}
      {stripAnsi(parts.slice(3, -1).join(' '))} <span className="git-meta">{stripAnsi(parts.at(-1))}</span>
    </div>
  );
}

const GitLog = memo(function GitLog({ text }) {
  if (!text) return <div className="git-line git-meta">(loading git history…)</div>;
  return text.split('\n').map((l, i) => <GitLine key={i} line={l} />);
});

// read-only history; newest commits are at the top, so no scroll-to-bottom here
export function GitPanel({ rect, max, tiles }) {
  const bodyRef = useRef(null);
  const [text, setText] = useState('');
  const fetched = useRef({ at: 0, busy: false });
  const refresh = () => {
    const f = fetched.current;
    if (f.busy || Date.now() - f.at < 5000) return;
    f.busy = true;
    getJson('/gittree')
      .then(j => setText(j.ok ? j.log : (j.text || 'git history unavailable')), () => { /* offline: retry on the next tick */ })
      .finally(() => { fetched.current = { at: Date.now(), busy: false }; });
  };
  // refresh as the run moves (every snapshot re-renders this tile; refresh self-throttles),
  // and on a slow timer to catch commits made outside skylla while the run is idle
  useEffect(refresh);
  useEffect(() => {
    const id = setInterval(refresh, 15000);
    return () => clearInterval(id);
  }, []);

  const shown = useFrozenWhileSelecting(bodyRef, text);
  const info = { tag: 'git', tagColor: '#6e7681', meta: 'history · read-only', status: 'live' };
  return (
    <Panel name="::git" rect={rect} max={max} tiles={tiles} info={info}>
      <div className="body" ref={bodyRef}><GitLog text={shown} /></div>
    </Panel>
  );
}
