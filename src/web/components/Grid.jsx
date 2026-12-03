// The tiling area: one panel per session plus the optional shell/git tiles, placed by the
// split tree. Drag a panel's header onto another panel's half to split it; drag a gutter to resize.
import { useMemo, useRef, useState } from 'react';
import { sessionsOf } from '../util.js';
import { computeRects, guttersOf, hasTile } from '../layout.js';
import { WorkerPanel } from './WorkerPanel.jsx';
import { ShellPanel, GitPanel } from './Tiles.jsx';

export function Grid({ gridRef, s, tree, dispatch, maximized, onToggleMax, onTranscript, onDiff }) {
  const sessions = sessionsOf(s);
  const rects = useMemo(() => computeRects(tree), [tree]);
  const gutters = useMemo(() => guttersOf(tree), [tree]);

  // --- drag a tile onto another tile's half ---
  const dragName = useRef(null);
  const pendingDrop = useRef(null);
  const [hint, setHint] = useState(null); // where the dragged tile would land
  const tiles = {
    toggleMax: onToggleMax,
    dragStart: name => { dragName.current = name; },
    dragEnd: () => { dragName.current = null; pendingDrop.current = null; setHint(null); },
    dragOver: (name, e) => {
      if (!dragName.current || dragName.current === name) return; // file drags fall through to the upload handler
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      const rx = (e.clientX - r.left) / r.width, ry = (e.clientY - r.top) / r.height;
      const side = Math.min(rx, 1 - rx) < Math.min(ry, 1 - ry)
        ? (rx < .5 ? 'left' : 'right')
        : (ry < .5 ? 'top' : 'bottom');
      pendingDrop.current = { target: name, side };
      const g = gridRef.current.getBoundingClientRect();
      const box = { left: r.left - g.left, top: r.top - g.top, width: r.width, height: r.height };
      if (side === 'left') box.width /= 2;
      else if (side === 'right') { box.left += box.width / 2; box.width /= 2; }
      else if (side === 'top') box.height /= 2;
      else { box.top += box.height / 2; box.height /= 2; }
      setHint(prev => prev && Object.keys(box).every(k => prev[k] === box[k]) ? prev : box);
    },
    dragLeave: e => { if (!e.currentTarget.contains(e.relatedTarget)) setHint(null); },
    drop: (name, e) => {
      const src = dragName.current, to = pendingDrop.current;
      if (!src || !to || to.target !== name) return;
      e.preventDefault();
      e.stopPropagation();
      dragName.current = null;
      pendingDrop.current = null;
      setHint(null);
      dispatch({ type: 'drop', src, to });
    },
  };

  // --- drag a gutter to resize the two sides of a split ---
  const [resizing, setResizing] = useState(false);
  const startResize = (e, g) => {
    e.preventDefault();
    setResizing(true);
    const move = ev => {
      const box = gridRef.current.getBoundingClientRect();
      const ratio = g.dir === 'row'
        ? ((ev.clientX - box.left) / box.width * 100 - g.rect.x) / g.rect.w
        : ((ev.clientY - box.top) / box.height * 100 - g.rect.y) / g.rect.h;
      dispatch({ type: 'ratio', path: g.path, ratio: Math.min(.85, Math.max(.15, ratio)) });
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      setResizing(false);
      dispatch({ type: 'saveLayout' });
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };

  const common = name => ({ rect: rects[name], max: maximized === name, tiles });
  return (
    <div id="grid" ref={gridRef} className={(sessions.length ? '' : 'none') + (resizing ? ' dragging' : '')}>
      <div id="drophint" hidden={!hint} style={hint ?? undefined} />
      {sessions.map(w => (
        <WorkerPanel key={w.name} w={w} {...common(w.name)} onTranscript={onTranscript} onDiff={onDiff} />
      ))}
      {hasTile(tree, '::shell') && <ShellPanel log={s?.shellLog ?? []} {...common('::shell')} />}
      {hasTile(tree, '::git') && <GitPanel {...common('::git')} />}
      {gutters.map(g => (
        <div
          key={g.path}
          className={'gutter ' + (g.dir === 'row' ? 'v' : 'h')}
          style={g.dir === 'row'
            ? { left: `calc(${g.at}% - 4px)`, top: g.rect.y + '%', height: g.rect.h + '%' }
            : { top: `calc(${g.at}% - 4px)`, left: g.rect.x + '%', width: g.rect.w + '%' }}
          onMouseDown={e => startResize(e, g)}
        />
      ))}
    </div>
  );
}
