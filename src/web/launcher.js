// Start screen: folder trust, model / effort / mode / budget for a new run, and the resume list.
import { esc, ago } from './util.js';
import { api, prefGet, prefSet } from './api.js';
import { input } from './dom.js';
import { lastState } from './render.js';
import { updateModelBtn } from './modelmenu.js';

// Workspace trust: claude ignores a folder's .claude settings (permission rules)
// until it is trusted, and headless workers never show the trust dialog.
export async function ensureTrust(dir) {
  try {
    const { trusted } = await (await fetch(api(`/trust?dir=${encodeURIComponent(dir)}`))).json();
    if (trusted) return true;
    if (!confirm(`Trust this folder?

${dir}

Claude will apply its .claude settings (permission rules, hooks, MCP servers). Only trust code you know.`)) return false;
    const r = await (await fetch(api('/trust'), { method: 'POST', body: JSON.stringify({ dir }) })).json();
    if (!r.trusted) alert('Could not record trust in ~/.claude.json.');
    return r.trusted;
  } catch { return false; }
}

// --- start screen ---
const launcherEl = document.getElementById('launcher');
export const CHAT_PLACEHOLDER = 'message the orchestrator — prefix @w1 or @<session-id> to target a worker · Shift+Enter for a new line';
let launcherDir = null;
export let launcherModel = 'sonnet';
launcherModel = prefGet('skylla.launcherModel') || 'sonnet';
export function setLauncherModel(m) {
  launcherModel = m;
  prefSet('skylla.launcherModel', m);
  for (const b of document.querySelectorAll('#l-models [data-m]')) b.classList.toggle('sel', b.dataset.m === m);
  updateModelBtn();
  if (lastState?.launcher) input.placeholder = 'type your first task and press Enter to start a new run on ' + m;
}
for (const b of document.querySelectorAll('#l-models [data-m]')) b.addEventListener('click', () => setLauncherModel(b.dataset.m));

// "2026-11-25T21-23-24" (UTC) -> local "25 Nov 2026, 22:23"
function runWhen(id) {
  const m = id.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)/);
  if (!m) return id;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// one run in a resume list: what it was about, then when/what/how much
export function runRowHtml(r, i, cls) {
  const model = esc(String(r.orch).replace('claude-', '').replace(/-[0-9].*$/, ''));
  return '<div class="' + cls + '" data-id="' + esc(r.id) + '" title="resume this run (' + esc(r.id) + ')">'
    + '<span class="runtitle' + (r.titleFromTask ? '' : ' fallback') + '">' + esc(r.title ?? r.id) + '</span>'
    + (r.last ? '<span class="runlast">↳ ' + esc(r.last) + '</span>' : '')
    + '<span class="runmeta">'
    + (i === 0 ? '<span class="latest">most recent</span>' : '')
    + '<span>active ' + esc(r.lastActive ? ago(r.lastActive) : runWhen(r.id)) + '</span>'
    + '<span>started ' + esc(runWhen(r.id)) + '</span>'
    + '<span>' + model + '</span>'
    + '<span>' + (r.replies ?? 0) + ' repl' + (r.replies === 1 ? 'y' : 'ies') + '</span>'
    + (r.workers ? '<span>' + r.workers + ' worker' + (r.workers === 1 ? '' : 's') + '</span>' : '')
    + '<span>' + esc(r.spendLabel ?? (r.cost ?? 0).toFixed(2) + 'eq') + '</span>'
    + '</span></div>';
}

async function loadLauncherRuns() {
  const list = document.getElementById('l-runs');
  document.getElementById('l-dir').textContent = launcherDir;
  list.innerHTML = '<div class="lhint">loading…</div>';
  let runs = [];
  try { runs = await (await fetch(api('/runs?dir=' + encodeURIComponent(launcherDir)))).json(); } catch { /* offline */ }
  if (!runs.length) { list.innerHTML = '<div class="lhint">No previous runs in this folder.</div>'; return; }
  list.innerHTML = runs.map((r, i) => runRowHtml(r, i, 'lrun')).join('');
  for (const row of list.querySelectorAll('.lrun')) row.addEventListener('click', () => launch({ action: 'resume', runId: row.dataset.id }));
}

export async function launch(opts) {
  try {
    const b = launcherBudget();
    if (b === undefined) return alert('Budget must be a number of 0 or more, or "unlimited".');
    // new run: always send the cap; resume: only when the user changed it (else the run keeps its own)
    const budget = opts.action === 'resume' && !budgetTouched ? null : b;
    const r = await (await fetch(api('/start'), { method: 'POST', body: JSON.stringify({ dir: launcherDir, model: launcherModel, effort: launcherEffort, mode: modeTouched ? launcherMode : null, budget, ...opts }) })).json();
    if (!r.ok) alert(r.text ?? 'could not start');
  } catch { alert('could not reach skylla'); }
}
document.getElementById('l-start').addEventListener('click', () => launch({ action: 'new' }));
if (window.skylla) {
  const pickBtn = document.getElementById('l-pick');
  pickBtn.hidden = false;
  pickBtn.addEventListener('click', async () => {
    const dir = await window.skylla.pickFolder();
    if (!dir) return;
    await ensureTrust(dir);
    launcherDir = dir;
    loadLauncherRuns();
  });
}

// budget field: remembered across launches; prefilled from --budget / default otherwise
const budgetInput = document.getElementById('l-budget');
let budgetTouched = false;
// a number >= 0, or the string 'unlimited' (also ∞/inf/none/off); null when invalid
export function parseLauncherBudget(v) {
  v = String(v).trim();
  if (/^(unlimited|∞|inf(inity)?|none|off|no ?limit)$/i.test(v)) return 'unlimited';
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  return parseFloat(v);
}
function launcherBudget() {
  const v = budgetInput.value.trim();
  if (v === '') return null;
  return parseLauncherBudget(v) ?? undefined;
}
function updateBudgetHint() {
  const n = launcherBudget();
  document.getElementById('l-budget-pw').textContent = n == null ? '?' : n === 'unlimited' ? '∞ ' : String(Math.round(n / 2 * 100) / 100);
}
budgetInput.addEventListener('input', () => {
  budgetTouched = true;
  prefSet('skylla.launcherBudget', budgetInput.value);
  updateBudgetHint();
});

let launcherShown = false;
export function renderLauncher(s) {
  launcherEl.hidden = !s.launcher;
  // titlebar controls that only make sense with a run going
  for (const id of ['orch-model', 'shell-btn', 'resume-btn']) document.getElementById(id).style.display = s.launcher ? 'none' : '';
  document.querySelector('#titlebar .lbl').style.display = s.launcher ? 'none' : '';
  if (s.launcher && !launcherShown) {
    launcherDir = launcherDir ?? s.cwd;
    const saved = prefGet('skylla.launcherBudget');
    const cur = s.budget == null ? 'unlimited' : String(s.budget);
    budgetInput.value = s.budgetFromArgs ? cur : (saved || cur);
    budgetTouched = false;
    updateBudgetHint();
    setLauncherModel(launcherModel);
    setLauncherMode(s.permMode ?? 'acceptEdits');
    modeTouched = false;
    loadLauncherRuns();
  }
  if (!s.launcher && launcherShown) {
    input.placeholder = CHAT_PLACEHOLDER;
    launcherDir = null;
  }
  launcherShown = s.launcher;
}

export let launcherEffort = null;
launcherEffort = prefGet('skylla.launcherEffort') || null;

// start-card Effort / Mode rows (effort shared with the input-corner switcher)
export function setLauncherEffort(v) {
  launcherEffort = v;
  prefSet('skylla.launcherEffort', v || null);
  for (const b of document.querySelectorAll('#l-efforts [data-e]')) b.classList.toggle('sel', b.dataset.e === v);
}
for (const b of document.querySelectorAll('#l-efforts [data-e]'))
  b.addEventListener('click', () => { setLauncherEffort(launcherEffort === b.dataset.e ? null : b.dataset.e); updateModelBtn(); });
setLauncherEffort(launcherEffort); // initial highlight from saved prefs

let launcherMode = null;
let modeTouched = false; // untouched -> /start sends no mode and a resume keeps its saved one
function setLauncherMode(v) {
  launcherMode = v;
  for (const b of document.querySelectorAll('#l-modes [data-mode]')) b.classList.toggle('sel', b.dataset.mode === v);
}
for (const b of document.querySelectorAll('#l-modes [data-mode]'))
  b.addEventListener('click', () => {
    const v = b.dataset.mode;
    if (v === 'bypassPermissions' && launcherMode !== v
      && !confirm('Bypass mode: every session runs any tool without asking (skylla\'s git guards still apply). Continue?')) return;
    setLauncherMode(v);
    modeTouched = true;
  });
