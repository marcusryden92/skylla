// Tile layout: the split tree, its persistence, drag-to-split and resize gutters.
import { api } from './api.js';
import { grid } from './dom.js';
import { lastState, render } from './render.js';

// --- tiling layout: binary split tree { type:'split', dir:'row'|'col', ratio, a, b } | { type:'leaf', name } ---
export let tree = null;
let treeLoaded = false;
const mkLeaf = name => ({ type: 'leaf', name });

export function* leavesOf(node) {
  if (!node) return;
  if (node.type === 'leaf') yield node;
  else { yield* leavesOf(node.a); yield* leavesOf(node.b); }
}
function removeLeaf(node, name) {
  if (!node) return null;
  if (node.type === 'leaf') return node.name === name ? null : node;
  node.a = removeLeaf(node.a, name);
  node.b = removeLeaf(node.b, name);
  if (!node.a) return node.b;
  if (!node.b) return node.a;
  return node;
}
export function computeRects(node, rect, out) {
  if (!node) return out;
  if (node.type === 'leaf') { out[node.name] = rect; return out; }
  const r = node.ratio ?? .5;
  if (node.dir === 'row') {
    computeRects(node.a, { x: rect.x, y: rect.y, w: rect.w * r, h: rect.h }, out);
    computeRects(node.b, { x: rect.x + rect.w * r, y: rect.y, w: rect.w * (1 - r), h: rect.h }, out);
  } else {
    computeRects(node.a, { x: rect.x, y: rect.y, w: rect.w, h: rect.h * r }, out);
    computeRects(node.b, { x: rect.x, y: rect.y + rect.h * r, w: rect.w, h: rect.h * (1 - r) }, out);
  }
  return out;
}
// importance: orchestrator heaviest, then by model tier
const weightOf = w => w.name === 'orch' ? 4 : w.mult >= 1.5 ? 3 : w.mult >= 1 ? 2 : 1;

// new worker: split the largest tile; direction follows its aspect; share follows weight
export function insertWorker(w, ws) {
  if (!tree) { tree = mkLeaf(w.name); return; }
  const rects = computeRects(tree, { x: 0, y: 0, w: 100, h: 100 }, {});
  let best = null, bestArea = -1;
  for (const l of leavesOf(tree)) {
    const r = rects[l.name];
    const area = (r?.w ?? 0) * (r?.h ?? 0);
    if (area > bestArea) { bestArea = area; best = l; }
  }
  const gw = grid.clientWidth || 1600, gh = grid.clientHeight || 800;
  const r = rects[best.name];
  const dir = (r.w / 100 * gw) >= (r.h / 100 * gh) ? 'row' : 'col';
  const wOld = weightOf(ws.find(x => x.name === best.name) ?? { mult: 1 });
  const ratio = Math.min(.75, Math.max(.25, wOld / (wOld + weightOf(w))));
  const old = { ...best };
  Object.assign(best, { type: 'split', dir, ratio, a: old, b: mkLeaf(w.name) });
  delete best.name;
}
export function syncLayout(ws) {
  const names = new Set(ws.map(w => w.name));
  let changed = false;
  for (const l of [...leavesOf(tree)]) {
    if (!names.has(l.name) && !l.name.startsWith('::')) { tree = removeLeaf(tree, l.name); changed = true; }
  }
  const have = new Set([...leavesOf(tree)].map(l => l.name));
  for (const w of ws) {
    if (!have.has(w.name)) { insertWorker(w, ws); have.add(w.name); changed = true; }
  }
  if (changed) saveLayout();
}
let saveTimer = null;
export function saveLayout() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() =>
    fetch(api('/layout'), { method: 'POST', body: JSON.stringify({ tree }) }), 400);
}

// VS Code style: drop a panel on another's left/right/top/bottom half to split that space
export function applyDrop(src, { target, side }) {
  if (src === target) return;
  tree = removeLeaf(tree, src);
  const t = [...leavesOf(tree)].find(l => l.name === target);
  if (!t) { tree = tree ? { type: 'split', dir: 'row', ratio: .5, a: tree, b: mkLeaf(src) } : mkLeaf(src); }
  else {
    const old = { ...t };
    const dir = side === 'left' || side === 'right' ? 'row' : 'col';
    const first = side === 'left' || side === 'top';
    Object.assign(t, { type: 'split', dir, ratio: .5, a: first ? mkLeaf(src) : old, b: first ? old : mkLeaf(src) });
    delete t.name;
  }
  saveLayout();
  if (lastState) render(lastState);
}

export const dropHint = () => document.getElementById('drophint');
export function showDropHint(el, side) {
  const g = grid.getBoundingClientRect(), r = el.getBoundingClientRect();
  const hint = dropHint();
  let { left, top, width, height } = { left: r.left - g.left, top: r.top - g.top, width: r.width, height: r.height };
  if (side === 'left') width /= 2;
  else if (side === 'right') { left += width / 2; width /= 2; }
  else if (side === 'top') height /= 2;
  else { top += height / 2; height /= 2; }
  Object.assign(hint.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
  hint.hidden = false;
}

export function renderGutters() {
  for (const el of grid.querySelectorAll('.gutter')) el.remove();
  if (!tree) return;
  (function walk(node, rect) {
    if (!node || node.type === 'leaf') return;
    const r = node.ratio ?? .5;
    let ra, rb;
    const el = document.createElement('div');
    if (node.dir === 'row') {
      ra = { x: rect.x, y: rect.y, w: rect.w * r, h: rect.h };
      rb = { x: rect.x + rect.w * r, y: rect.y, w: rect.w * (1 - r), h: rect.h };
      el.className = 'gutter v';
      el.style.left = `calc(${rect.x + rect.w * r}% - 4px)`;
      el.style.top = rect.y + '%';
      el.style.height = rect.h + '%';
    } else {
      ra = { x: rect.x, y: rect.y, w: rect.w, h: rect.h * r };
      rb = { x: rect.x, y: rect.y + rect.h * r, w: rect.w, h: rect.h * (1 - r) };
      el.className = 'gutter h';
      el.style.top = `calc(${rect.y + rect.h * r}% - 4px)`;
      el.style.left = rect.x + '%';
      el.style.width = rect.w + '%';
    }
    el.addEventListener('mousedown', e => startGutterDrag(e, node, rect));
    grid.appendChild(el);
    walk(node.a, ra);
    walk(node.b, rb);
  })(tree, { x: 0, y: 0, w: 100, h: 100 });
}

function startGutterDrag(e, node, rect) {
  e.preventDefault();
  grid.classList.add('dragging');
  const move = ev => {
    const g = grid.getBoundingClientRect();
    const ratio = node.dir === 'row'
      ? ((ev.clientX - g.left) / g.width * 100 - rect.x) / rect.w
      : ((ev.clientY - g.top) / g.height * 100 - rect.y) / rect.h;
    node.ratio = Math.min(.85, Math.max(.15, ratio));
    if (lastState) render(lastState);
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    grid.classList.remove('dragging');
    saveLayout();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

// first snapshot: adopt the server-persisted layout for this project
export function adoptLayout(saved) {
  if (!treeLoaded) { tree = saved ?? null; treeLoaded = true; }
}
// drop a tile (the synthetic ::shell / ::git ones are toggled from the titlebar)
export function removeTile(name) { tree = removeLeaf(tree, name); }
