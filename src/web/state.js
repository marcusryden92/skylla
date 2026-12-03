// Dashboard state: the latest server snapshot plus the tile layout, kept in one reducer
// so a new session and its tile always reach the screen in the same render.
import { useEffect, useReducer } from 'react';
import { api, post } from './api.js';
import { sessionsOf } from './util.js';
import { syncTree, dropTile, setRatio, insertTile, removeTile, hasTile } from './layout.js';
import { notifyTransitions } from './notify.js';

const initial = {
  s: null,          // latest snapshot from the server; null until the first one arrives
  offline: false,   // the event stream is down
  tree: null,       // tile layout (see layout.js)
  treeLoaded: false,
  layoutRev: 0,     // bumped by every layout change that should be saved
};

function reducer(st, a) {
  const relaid = tree => tree === st.tree ? st : { ...st, tree, layoutRev: st.layoutRev + 1 };
  switch (a.type) {
    case 'snapshot': {
      // first snapshot: adopt the server-persisted layout for this project
      const base = st.treeLoaded ? st.tree : (a.s.layout ?? null);
      const tree = syncTree(base, sessionsOf(a.s), a.grid);
      return { s: a.s, offline: false, tree, treeLoaded: true, layoutRev: st.layoutRev + (tree === base ? 0 : 1) };
    }
    case 'offline': return st.offline ? st : { ...st, offline: true };
    case 'drop': return relaid(dropTile(st.tree, a.src, a.to));
    case 'ratio': return { ...st, tree: setRatio(st.tree, a.path, a.ratio) }; // mid-drag: saved on release
    case 'saveLayout': return { ...st, layoutRev: st.layoutRev + 1 };
    // the synthetic ::shell / ::git tiles, toggled from the titlebar
    case 'toggleTile': return relaid(hasTile(st.tree, a.name)
      ? removeTile(st.tree, a.name)
      : insertTile(st.tree, { name: a.name, mult: 0.5 }, st.s?.workers ?? [], a.grid));
    default: return st;
  }
}

// new tiles split along the longer side of the tile they land in, so the grid's real size matters
export const gridSize = el => ({ w: el?.clientWidth || 1600, h: el?.clientHeight || 800 });

export function useDashboard(gridRef) {
  const [state, dispatch] = useReducer(reducer, initial);

  // stream state from the server; reconnect with backoff
  useEffect(() => {
    let es, timer, delay = 2000, uiVersion = null;
    const connect = () => {
      es = new EventSource(api('/events'));
      es.onmessage = e => {
        const s = JSON.parse(e.data);
        // the server stamps snapshots with the UI files' newest mtime: a change means a newer UI exists
        if (s.uiVersion) {
          if (uiVersion && s.uiVersion !== uiVersion) return location.reload();
          uiVersion = s.uiVersion;
        }
        notifyTransitions(s);
        dispatch({ type: 'snapshot', s, grid: gridSize(gridRef.current) });
      };
      es.onopen = () => { delay = 2000; };
      es.onerror = () => {
        dispatch({ type: 'offline' });
        es.close();
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      };
    };
    connect();
    return () => { es.close(); clearTimeout(timer); };
  }, [gridRef]);

  // the layout persists per project, server-side
  useEffect(() => {
    if (!state.layoutRev) return;
    const t = setTimeout(() => post('/layout', { tree: state.tree }), 400);
    return () => clearTimeout(t);
  }, [state.layoutRev]);

  return [state, dispatch];
}
