// Synthetic tiles: the shared shell console (::shell) and git history (::git).
import { COLOR, esc } from './util.js';
import { api } from './api.js';
import { tree, leavesOf, insertWorker, saveLayout, removeTile } from './layout.js';
import { panels } from './panel.js';
import { lastState, render } from './render.js';

// shared shell console tile
export function renderShell(p, s) {
  const { el, body } = p;
  const tag = el.querySelector('.tag');
  tag.textContent = 'shell';
  tag.style.background = '#8b949e';
  el.querySelector('.meta').textContent = `${(s.shellLog ?? []).length} commands`;
  el.querySelector('.cost').textContent = '';
  el.querySelector('.ctxpct').textContent = '';
  el.querySelector('.burn').textContent = '';
  const st = el.querySelector('.status');
  st.textContent = 'live';
  st.className = 'status';
  el.querySelector('.ctx > div').style.width = '0%';

  const sel = document.getSelection();
  if (sel && !sel.isCollapsed && body.contains(sel.anchorNode)) return;
  const first = body.dataset.html === undefined;
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  const html = (s.shellLog ?? []).map(e =>
    `<div class="sh-cmd"><span class="tag" style="background:${COLOR[e.color] ?? '#8b949e'}">${esc(e.w)}</span> <span class="dollar">$</span> ${esc(e.cmd)}</div>`
    + (e.out ? `<div class="sh-out">${esc(e.out)}</div>` : '')
  ).join('') || '<div class="sh-out">(no shell commands yet)</div>';
  if (body.dataset.html !== html) {
    body.innerHTML = html;
    body.dataset.html = html;
    if (first || nearBottom) body.scrollTop = body.scrollHeight;
  }
}

document.getElementById('shell-btn').addEventListener('click', () => {
  if ([...leavesOf(tree)].some(l => l.name === '::shell')) removeTile('::shell');
  else insertWorker({ name: '::shell', mult: 0.5 }, lastState?.workers ?? []);
  saveLayout();
  if (lastState) render(lastState);
});

// --- read-only git history tile (::git) ---
let gitCache = { at: 0, text: '', fetching: false };
function refreshGit() {
  if (gitCache.fetching || Date.now() - gitCache.at < 5000) return;
  gitCache.fetching = true;
  fetch(api('/gittree')).then(r => r.json()).then(j => {
    gitCache = { at: Date.now(), text: j.ok ? j.log : (j.text || 'git history unavailable'), fetching: false };
    const p = panels.get('::git');
    if (p) renderGitBody(p);
  }).catch(() => { gitCache.fetching = false; gitCache.at = Date.now(); });
}
// catch commits made outside skylla while the tile is open; refreshGit self-throttles
setInterval(() => { if ([...leavesOf(tree)].some(l => l.name === '::git')) refreshGit(); }, 15000);

// git colors each graph lane with ANSI SGR codes (--color=always); map them to the dashboard palette
const ANSI_COLORS = {
  31: '#f87171', 32: '#4ade80', 33: '#facc15', 34: 'var(--link)', 35: '#d2a8ff', 36: '#56d4dd', 37: '#e6edf3',
  91: '#ff7b72', 92: '#7ee787', 93: '#f8e16c', 94: '#79c0ff', 95: '#e2c5ff', 96: '#76e3ea', 97: '#f0f6fc',
};
const stripAnsi = s => s.replace(/\x1b\[[0-9;]*m/g, '');
function ansiToHtml(s) {
  const parts = s.split(/\x1b\[([0-9;]*)m/);
  let html = '', color = null;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) { // literal text between SGR codes
      if (parts[i]) html += color ? `<span style="color:${color}">${esc(parts[i])}</span>` : esc(parts[i]);
    } else {
      const codes = parts[i].split(';').filter(Boolean).map(Number);
      if (!codes.length || codes.includes(0)) color = null;
      for (const c of codes) if (ANSI_COLORS[c]) color = ANSI_COLORS[c];
    }
  }
  return html;
}
function gitLineHtml(l) {
  const parts = l.split('\x1f'); // graph art \x1f hash \x1f refs \x1f subject \x1f author+date
  if (parts.length < 5) return `<div class="git-line git-graph">${ansiToHtml(l)}</div>`;
  const refs = stripAnsi(parts[2]).trim();
  return `<div class="git-line"><span class="git-graph">${ansiToHtml(parts[0])}</span><span class="git-hash">${esc(stripAnsi(parts[1]))}</span> `
    + (refs ? `<span class="git-ref">${esc(refs)}</span> ` : '')
    + `${esc(stripAnsi(parts.slice(3, -1).join(' ')))} <span class="git-meta">${esc(stripAnsi(parts.at(-1)))}</span></div>`;
}
export function renderGit(p) {
  const { el } = p;
  el.querySelector('.tag').textContent = 'git';
  el.querySelector('.tag').style.background = '#6e7681';
  el.querySelector('.meta').textContent = 'history · read-only';
  el.querySelector('.cost').textContent = '';
  el.querySelector('.ctxpct').textContent = '';
  el.querySelector('.burn').textContent = '';
  const st = el.querySelector('.status');
  st.textContent = 'live';
  st.className = 'status';
  el.querySelector('.ctx > div').style.width = '0%';
  refreshGit();
  renderGitBody(p);
}
function renderGitBody(p) {
  const body = p.body;
  const sel = document.getSelection();
  if (sel && !sel.isCollapsed && body.contains(sel.anchorNode)) return;
  const html = gitCache.text
    ? gitCache.text.split('\n').map(gitLineHtml).join('')
    : '<div class="git-line git-meta">(loading git history…)</div>';
  if (body.dataset.html !== html) {
    body.innerHTML = html;
    body.dataset.html = html; // newest commits are at the top: no scroll-to-bottom here
  }
}
document.getElementById('git-btn').addEventListener('click', () => {
  if ([...leavesOf(tree)].some(l => l.name === '::git')) removeTile('::git');
  else { gitCache.at = 0; insertWorker({ name: '::git', mult: 0.5 }, lastState?.workers ?? []); }
  saveLayout();
  if (lastState) render(lastState);
});
