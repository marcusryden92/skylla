// Tile layout as data: a binary split tree and the pure operations on it.
//   { type: 'split', dir: 'row'|'col', ratio, a, b } | { type: 'leaf', name }
// Every operation returns a new tree (or the same one when nothing changed); nothing mutates.
const leaf = name => ({ type: 'leaf', name });
const split = (dir, ratio, a, b) => ({ type: 'split', dir, ratio, a, b });
const WHOLE = { x: 0, y: 0, w: 100, h: 100 }; // rects are percentages of the grid

export function* leavesOf(node) {
  if (!node) return;
  if (node.type === 'leaf') yield node;
  else { yield* leavesOf(node.a); yield* leavesOf(node.b); }
}
export const hasTile = (tree, name) => [...leavesOf(tree)].some(l => l.name === name);

export function removeTile(node, name) {
  if (!node) return null;
  if (node.type === 'leaf') return node.name === name ? null : node;
  const a = removeTile(node.a, name), b = removeTile(node.b, name);
  if (!a) return b;
  if (!b) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function replaceLeaf(node, name, make) {
  if (node.type === 'leaf') return node.name === name ? make(node) : node;
  const a = replaceLeaf(node.a, name, make), b = replaceLeaf(node.b, name, make);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

// the two halves of a split node's rect
function halves(node, rect) {
  const r = node.ratio ?? .5;
  return node.dir === 'row'
    ? [{ x: rect.x, y: rect.y, w: rect.w * r, h: rect.h }, { x: rect.x + rect.w * r, y: rect.y, w: rect.w * (1 - r), h: rect.h }]
    : [{ x: rect.x, y: rect.y, w: rect.w, h: rect.h * r }, { x: rect.x, y: rect.y + rect.h * r, w: rect.w, h: rect.h * (1 - r) }];
}

// -> { tileName: rect }
export function computeRects(node, rect = WHOLE, out = {}) {
  if (!node) return out;
  if (node.type === 'leaf') { out[node.name] = rect; return out; }
  const [ra, rb] = halves(node, rect);
  computeRects(node.a, ra, out);
  computeRects(node.b, rb, out);
  return out;
}

// one resize gutter per split: where it sits, and the path ('ab…') to its node
export function guttersOf(node, rect = WHOLE, path = '', out = []) {
  if (!node || node.type === 'leaf') return out;
  const [ra, rb] = halves(node, rect);
  out.push({ path, dir: node.dir, rect, at: node.dir === 'row' ? rb.x : rb.y });
  guttersOf(node.a, ra, path + 'a', out);
  guttersOf(node.b, rb, path + 'b', out);
  return out;
}

export function setRatio(node, path, ratio) {
  if (!node || node.type === 'leaf') return node;
  if (path === '') return { ...node, ratio };
  const side = path[0];
  return { ...node, [side]: setRatio(node[side], path.slice(1), ratio) };
}

// importance: orchestrator heaviest, then by model tier
const weightOf = w => w.name === 'orch' ? 4 : w.mult >= 1.5 ? 3 : w.mult >= 1 ? 2 : 1;

// new tile: split the largest one; direction follows its aspect; share follows weight
export function insertTile(tree, w, others, grid) {
  if (!tree) return leaf(w.name);
  const rects = computeRects(tree);
  let best = null, bestArea = -1;
  for (const l of leavesOf(tree)) {
    const r = rects[l.name];
    const area = r.w * r.h;
    if (area > bestArea) { bestArea = area; best = l; }
  }
  const r = rects[best.name];
  const dir = (r.w / 100 * grid.w) >= (r.h / 100 * grid.h) ? 'row' : 'col';
  const wOld = weightOf(others.find(x => x.name === best.name) ?? { mult: 1 });
  const ratio = Math.min(.75, Math.max(.25, wOld / (wOld + weightOf(w))));
  return replaceLeaf(tree, best.name, old => split(dir, ratio, old, leaf(w.name)));
}

// follow the run: drop the tiles of sessions that are gone, add tiles for new ones
export function syncTree(tree, sessions, grid) {
  const names = new Set(sessions.map(w => w.name));
  for (const l of [...leavesOf(tree)]) {
    if (!names.has(l.name) && !l.name.startsWith('::')) tree = removeTile(tree, l.name);
  }
  const have = new Set([...leavesOf(tree)].map(l => l.name));
  for (const w of sessions) {
    if (!have.has(w.name)) { tree = insertTile(tree, w, sessions, grid); have.add(w.name); }
  }
  return tree;
}

// VS Code style: drop a tile on another's left/right/top/bottom half to split that space
export function dropTile(tree, src, { target, side }) {
  if (src === target) return tree;
  const rest = removeTile(tree, src);
  if (!hasTile(rest, target)) return rest ? split('row', .5, rest, leaf(src)) : leaf(src);
  const dir = side === 'left' || side === 'right' ? 'row' : 'col';
  const first = side === 'left' || side === 'top';
  return replaceLeaf(rest, target, old => split(dir, .5, first ? leaf(src) : old, first ? old : leaf(src)));
}
