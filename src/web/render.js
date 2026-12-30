// The render loop: every server snapshot repaints the whole dashboard from scratch.
import { grid, input } from './dom.js';
import { tree, leavesOf, computeRects, syncLayout, renderGutters, adoptLayout } from './layout.js';
import { applyMax, panelFor, renderWorker, prunePanels, panels, maximized } from './panel.js';
import { autosize } from './input.js';
import { renderPlanUsage } from './statusbar.js';
import { renderShell, renderGit } from './tiles.js';
import { ensureTrust, renderLauncher } from './launcher.js';
import { remoteBtn, qrBtn } from './modals.js';
import { renderPlan } from './planbar.js';
import { notifyTransitions } from './notify.js';
import { updateModelBtn } from './modelmenu.js';
import { fillSelect, modeLabel, codexModeHint } from './providers.js';

export let lastState = null;

// The composer docks to the bottom of the orchestrator tile (or the maximized
// one, so it never hides behind a fullscreen panel); start screen: window bottom.
const inputbar = document.getElementById('inputbar');
function dockInput() {
  const target = (maximized && panels.get(maximized)?.el) || panels.get('orch')?.el || null;
  if (inputbar.parentElement === (target ?? document.body)) return;
  const hadFocus = document.activeElement === input;
  if (target) target.appendChild(inputbar);
  else document.body.insertBefore(inputbar, document.getElementById('statusbar'));
  if (hadFocus) input.focus();
  autosize();
  setTimeout(autosize, 300); // re-wrap once the tile's size transition settles
}

let uiVersionSeen = null;
let trustCheckedCwd = null; // the folder whose workspace trust was last checked
export function render(s) {
  // the server stamps snapshots with the UI files' newest mtime: a change means a newer UI exists
  if (s.uiVersion) {
    if (uiVersionSeen && s.uiVersion !== uiVersionSeen) return location.reload();
    uiVersionSeen = s.uiVersion;
  }
  lastState = s;
  const tiles = [...(s.orchestrator ? [s.orchestrator] : []), ...s.workers];
  grid.classList.toggle('none', tiles.length === 0);

  adoptLayout(s.layout);
  syncLayout(tiles);
  const rects = computeRects(tree, { x: 0, y: 0, w: 100, h: 100 }, {});

  const alive = new Set();
  const gridW = grid.clientWidth || 1600;
  const placePanel = (p, r, name) => {
    if (!r) return;
    p.el.style.left = `calc(${r.x}% + 3px)`;
    p.el.style.top = `calc(${r.y}% + 3px)`;
    p.el.style.width = `calc(${r.w}% - 6px)`;
    p.el.style.height = `calc(${r.h}% - 6px)`;
    // narrow tiles shed header detail; a maximized tile spans the window instead
    const pxW = name === maximized ? Infinity : gridW * r.w / 100 - 6;
    for (const t of [560, 500, 440, 360, 300, 230]) p.el.classList.toggle('w-lt-' + t, pxW < t);
    if (!p.el.dataset.laid) {
      p.el.dataset.laid = '1';
      requestAnimationFrame(() => p.el.classList.add('ready')); // no transition on first placement
    }
  };
  for (const w of tiles) {
    alive.add(w.name);
    const p = panelFor(w.name, grid);
    if (w.name === 'orch') p.el.classList.add('orchp');
    placePanel(p, rects[w.name], w.name); // size before render: scroll math needs real geometry
    renderWorker(p, w);
  }
  if ([...leavesOf(tree)].some(l => l.name === '::shell')) {
    alive.add('::shell');
    const p = panelFor('::shell', grid);
    placePanel(p, rects['::shell'], '::shell');
    renderShell(p, s);
  }
  if ([...leavesOf(tree)].some(l => l.name === '::git')) {
    alive.add('::git');
    const p = panelFor('::git', grid);
    placePanel(p, rects['::git'], '::git');
    renderGit(p);
  }
  prunePanels(alive);
  renderGutters();
  applyMax();
  dockInput();

  renderPlan(s);
  const running = s.workers.filter(w => w.status === 'running').length;
  const totalCost = s.totalCost;
  notifyTransitions(s, totalCost);
  const totalBurn = s.workers.reduce((a, w) => a + w.burn, 0) + (s.orchestrator?.burn ?? 0);
  document.getElementById('s-run').textContent = s.spendLabel;
  document.getElementById('s-week').textContent = s.weekIncomplete && !s.weekUsd
    ? 'unavailable' : `${s.weekIncomplete ? '≥' : ''}$${(s.weekUsd ?? 0).toFixed(2)}eq`;
  document.getElementById('s-burn').textContent = totalBurn.toFixed(2);
  document.getElementById('s-workers').textContent = `${running}/${s.workers.length}`;
  document.getElementById('s-cap').textContent = s.budget == null ? '∞' : s.budget.toFixed(0);
  document.getElementById('flag-budget').style.display = s.budget != null && totalCost > s.budget * 0.8 ? '' : 'none';
  document.getElementById('flag-done').style.display = s.done ? '' : 'none';
  document.getElementById('cwd').textContent = s.cwd ?? '';
  if (!s.launcher && s.provider === 'claude' && s.cwd && s.cwd !== trustCheckedCwd) {
    trustCheckedCwd = s.cwd;
    ensureTrust(s.cwd);
  }
  renderLauncher(s);
  updateModelBtn();
  renderPlanUsage(s.planUsage, s.provider);
  qrBtn.hidden = !s.remoteUrl;
  remoteBtn.hidden = !!s.remoteUrl;
  const modeSel = document.getElementById('perm-mode');
  if (document.activeElement !== modeSel)
    fillSelect(modeSel, s.controls.modes.map(id => [id, modeLabel(s.provider, id)]), s.permMode);
  modeSel.disabled = s.launcher || !s.controls.mode;
  modeSel.title = s.provider === 'openai' ? 'Choose at launch. ' + codexModeHint : 'Permission mode for all sessions.';
  modeSel.classList.toggle('danger', s.permMode === 'bypassPermissions');
  const sel = document.getElementById('orch-model');
  if (document.activeElement !== sel)
    fillSelect(sel, s.catalog.map(({ id, label }) => [id, label]), s.provider === 'openai' ? s.orchestrator?.model : s.orchestrator?.label);
  sel.disabled = !s.orchestrator?.controls.model;
  const restart = document.getElementById('restart-btn');
  restart.disabled = s.launcher || !s.controls.restart;
  restart.title = s.controls.coldResume ? 'Close the Codex run and choose Resume to open a fresh thread.' : 'Restart the backend and reattach hosted sessions.';
  const shell = document.getElementById('shell-btn');
  shell.disabled = !s.controls.shell;
  shell.title = s.controls.shell ? 'Toggle the shared shell console tile.' : 'Select Bypass at launch to enable Codex commands.';
  const attach = document.getElementById('attach');
  attach.disabled = !s.controls.upload;
  attach.title = s.controls.upload ? 'Attach a file to the current session.' : 'Attachments are unavailable in this session.';
  document.getElementById('active-provider').textContent = s.launcher ? '' : s.providers.find(p => p.id === s.provider)?.label ?? '';
}
