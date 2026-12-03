// The tile frame every panel shares: placement in the grid, header, context bar, buttons.
import { useEffect, useState } from 'react';

// rect is in % of the grid; tiles keep a 3px margin so neighbours sit 6px apart
const place = r => r && {
  left: `calc(${r.x}% + 3px)`, top: `calc(${r.y}% + 3px)`,
  width: `calc(${r.w}% - 6px)`, height: `calc(${r.h}% - 6px)`,
};

// info: { tag, tagColor, meta, cost, ctx, burn, burnColor, status, statusClass, ctxPct, ctxColor }
// actions: { copyId, transcript, diff, stop, kill } - a button shows only when its action is given
export function Panel({ name, rect, max, className = '', info, actions = {}, tiles, children }) {
  // moves and resizes animate, but only once the tile has been placed for the first time
  const placed = !!rect;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!placed) return;
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, [placed]);

  return (
    <div
      className={`panel ${className}${ready ? ' ready' : ''}${max ? ' max' : ''}`}
      style={place(rect) || undefined}
      data-name={name}
      onDragOver={e => tiles.dragOver(name, e)}
      onDragLeave={e => tiles.dragLeave(e)}
      onDrop={e => tiles.drop(name, e)}
    >
      <div
        className="head"
        draggable
        onDragStart={() => tiles.dragStart(name)}
        onDragEnd={() => tiles.dragEnd()}
        onDoubleClick={e => { if (!e.target.closest('.pb')) tiles.toggleMax(name); }}
      >
        <span className="tag" style={{ background: info.tagColor }}>{info.tag}</span>
        <span className="meta">{info.meta}</span>
        <span className="cost">{info.cost}</span>
        <span className="meta ctxpct">{info.ctx}</span>
        <span className="meta burn" style={{ color: info.burnColor }}>{info.burn}</span>
        <span className={`status ${info.statusClass ?? ''}`}>{info.status}</span>
        <span className="btns">
          {actions.copyId && <button className="pb pb-id" title="copy session id" onClick={actions.copyId}>id</button>}
          {actions.transcript && <button className="pb pb-tx" title="full transcript" onClick={actions.transcript}>tx</button>}
          {actions.diff && <button className="pb pb-diff" title="branch diff / merge" onClick={actions.diff}>Δ</button>}
          {actions.stop && <button className="pb pb-stop" title="interrupt current turn" onClick={actions.stop}>■</button>}
          <button className="pb pb-max" title="maximize (Esc to restore)" onClick={() => tiles.toggleMax(name)}>⛶</button>
          {actions.kill && <button className="pb pb-kill" title="kill worker" onClick={actions.kill}>✕</button>}
        </span>
      </div>
      <div className="ctx"><div style={{ width: `${info.ctxPct ?? 0}%`, background: info.ctxColor }} /></div>
      {children}
    </div>
  );
}
