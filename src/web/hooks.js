// Small hooks shared by the dashboard's components.
import { useEffect, useLayoutEffect, useRef } from 'react';

// Run `handler` for a document-level event while `active`; always sees the latest handler.
export function useDocumentEvent(type, handler, active = true) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!active) return;
    const on = e => latest.current(e);
    document.addEventListener(type, on);
    return () => document.removeEventListener(type, on);
  }, [type, active]);
}

// Close a popup on a click/press outside it. `refs` are the elements that count as inside
// (the popup, and the button that toggles it, which handles its own clicks).
export function useOutside(type, refs, onOutside, active) {
  useDocumentEvent(type, e => {
    if (!refs.some(r => r.current?.contains(e.target))) onOutside();
  }, active);
}

// Snapshots re-create every array and object: keep handing out the previous value while
// the new one is equal, so memoized children and effect deps only see real changes.
export function useStable(value, same) {
  const ref = useRef(value);
  if (!same(ref.current, value)) ref.current = value;
  return ref.current;
}

// Don't clobber an in-progress text selection (copy from a panel): while the user is
// selecting inside `ref`, keep returning the value from before the selection started.
export function useFrozenWhileSelecting(ref, value) {
  const shown = useRef(value);
  const sel = document.getSelection();
  const selecting = !!sel && !sel.isCollapsed && !!ref.current?.contains(sel.anchorNode);
  if (!selecting) shown.current = value;
  return shown.current;
}

// Keep a scrolling log on its newest line until the user scrolls up, and resume when
// they come back to the bottom. Returns the scroll handler that tracks which it is.
export function useStickToBottom(ref, deps) {
  const stick = useRef(true); // a fresh log (new page, or a resumed run replaying history) starts at the bottom
  useLayoutEffect(() => {
    if (stick.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, deps);
  // a tile that gets shorter (resize, a new neighbour) hides its last lines without any scroll event
  useEffect(() => {
    const el = ref.current;
    const ro = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return () => {
    const el = ref.current;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
}
