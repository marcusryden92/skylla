// Start screen: folder trust, model / effort / mode / budget for a new run, and the resume list.
import { esc, ago } from './util.js';
import { api, prefGet, prefSet } from './api.js';
import { input } from './dom.js';
import { lastState } from './render.js';
import { updateModelBtn } from './modelmenu.js';
import { fetchCatalog, modeLabel, codexModeHint, confirmCodexBypass } from './providers.js';
import { accountStatus, localAccounts, openAccounts } from './accounts.js';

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
const providerSelect = document.getElementById('l-provider');
const providerHint = document.getElementById('l-provider-hint');
export let launcherProvider = 'claude';
export let launcherCatalog;
export let launcherModel = 'sonnet';
export let launcherEffort = null;
let launcherMode = null;
let catalogVersion = 0;
const preference = name => 'skylla.launcher' + name + (launcherProvider === 'claude' ? '' : '.openai');
export const launcherModels = () => ['auto', ...(launcherCatalog?.models ?? []).map(model => model.id)];
export const launcherEfforts = () => selectedModel()?.efforts ?? [];

function selectedModel() {
  return launcherCatalog?.models.find(model => launcherModel === 'auto'
    ? model.isDefault || (launcherProvider === 'claude' && model.id === 'sonnet') : model.id === launcherModel);
}

export function setLauncherModel(m, remember = true) {
  launcherModel = m;
  if (remember) prefSet(preference('Model'), m);
  if (!launcherEfforts().includes(launcherEffort)) launcherEffort = null;
  renderEfforts();
  for (const b of document.querySelectorAll('#l-models [data-m]')) b.classList.toggle('sel', b.dataset.m === m);
  updateModelBtn();
  if (lastState?.launcher) input.placeholder = 'type your first task and press Enter to start a new run on ' + m;
}

function button(key, value, label, onClick) {
  const b = document.createElement('button');
  b.className = 'lbtn';
  b.dataset[key] = value;
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

async function refreshCatalog(defaults = {}) {
  const version = ++catalogVersion;
  launcherCatalog = null;
  launcherModel = defaults.model ?? prefGet(preference('Model')) ?? (launcherProvider === 'claude' ? 'sonnet' : 'auto');
  launcherEffort = defaults.effort ?? prefGet(preference('Effort'));
  launcherMode = defaults.mode ?? prefGet(preference('Mode')) ?? 'acceptEdits';
  if (launcherProvider === 'openai' && launcherMode === 'bypassPermissions' && !defaults.mode) launcherMode = 'acceptEdits';
  const models = document.getElementById('l-models');
  const spacer = models.querySelector('.spacer');
  for (const b of models.querySelectorAll('[data-m]')) b.remove();
  providerHint.textContent = 'Loading provider settings…';
  try {
    const catalog = await fetchCatalog(launcherProvider, launcherDir);
    if (version !== catalogVersion) return;
    launcherCatalog = catalog;
    for (const id of launcherModels()) {
      const option = catalog.models.find(model => model.id === id);
      models.insertBefore(button('m', id, id === 'auto' ? 'Auto' : option.label, () => setLauncherModel(id)), spacer);
    }
    let stale = '';
    if (!launcherModels().includes(launcherModel)) {
      stale = `Saved model ${launcherModel} is unavailable. Choose a model before starting. `;
      launcherModel = 'auto';
    }
    if (!catalog.modes.includes(launcherMode)) launcherMode = 'acceptEdits';
    providerHint.textContent = stale + (catalog.available
      ? launcherProvider === 'openai' ? 'Uses ChatGPT sign-in. Cold resume restores saved context. ' + codexModeHint : ''
      : launcherProvider === 'openai' ? 'Install Codex CLI and run codex login.' : 'Install Claude Code and sign in.');
  } catch (e) {
    if (version !== catalogVersion) return;
    providerHint.textContent = e.message;
  }
  for (const b of document.querySelectorAll('#l-modes [data-mode]')) {
    b.hidden = !(launcherCatalog?.modes ?? []).includes(b.dataset.mode);
    b.textContent = modeLabel(launcherProvider, b.dataset.mode);
  }
  setLauncherMode(launcherMode);
  setLauncherModel(launcherModel, false);
}

providerSelect.addEventListener('change', () => {
  launcherProvider = providerSelect.value;
  prefSet('skylla.launcherProvider', launcherProvider);
  refreshCatalog();
});
const launcherAccounts = document.getElementById('l-accounts');
launcherAccounts.hidden = !localAccounts;
launcherAccounts.addEventListener('click', () => openAccounts(launcherProvider));
document.addEventListener('skylla-account-connected', event => {
  if (launcherShown && event.detail === launcherProvider) refreshCatalog();
});

// "2026-11-25T21-23-24" (UTC) -> local "25 Nov 2026, 22:23"
function runWhen(id) {
  const m = id.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)/);
  if (!m) return id;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// one run in a resume list: what it was about, then when/what/how much
export function runRowHtml(r, i, cls) {
  const model = esc(r.provider === 'claude' ? String(r.orch).replace('claude-', '').replace(/-[0-9].*$/, '') : r.orch);
  return '<div class="' + cls + '" data-id="' + esc(r.id) + '" title="resume this run (' + esc(r.id) + ')">'
    + '<span class="runtitle' + (r.titleFromTask ? '' : ' fallback') + '">' + esc(r.title ?? r.id) + '</span>'
    + (r.last ? '<span class="runlast">↳ ' + esc(r.last) + '</span>' : '')
    + '<span class="runmeta">'
    + (i === 0 ? '<span class="latest">most recent</span>' : '')
    + '<span>active ' + esc(r.lastActive ? ago(r.lastActive) : runWhen(r.id)) + '</span>'
    + '<span>started ' + esc(runWhen(r.id)) + '</span>'
    + '<span>' + esc(r.provider === 'openai' ? 'Codex' : r.provider === 'claude' ? 'Claude' : 'Unknown provider') + ' · ' + model + '</span>'
    + (r.continuedFrom ? '<span title="Continued from ' + esc(r.continuedFrom) + '">continuation</span>' : '')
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
  for (const row of list.querySelectorAll('.lrun')) {
    const run = runs.find(r => r.id === row.dataset.id);
    row.addEventListener('click', () => launch({ action: 'resume', runId: run.id, savedProvider: run.provider }));
  }
}

export async function launch({ savedProvider, ...opts }) {
  try {
    const b = launcherBudget();
    if (b === undefined) {
      alert('Budget must be a number of 0 or more, or "unlimited".');
      return false;
    }
    // new run: always send the cap; resume: only when the user changed it (else the run keeps its own)
    const budget = opts.action === 'resume' && !budgetTouched ? null : b;
    const resume = opts.action === 'resume';
    const provider = resume ? savedProvider : launcherProvider;
    const bypass = provider === 'openai' && launcherProvider === provider && launcherMode === 'bypassPermissions';
    if (bypass && !confirmCodexBypass(launcherDir)) return false;
    const settings = resume ? (bypass ? { mode: launcherMode } : {})
      : { provider, model: launcherModel, effort: launcherEffort, mode: launcherMode };
    if (!resume && localAccounts) {
      const status = await accountStatus(provider).catch(() => 'unknown');
      if (['signed-out', 'pending', 'failed'].includes(status)) {
        openAccounts(provider);
        return false;
      }
    }
    if (provider === 'claude' && (!launcherCatalog || launcherCatalog.available))
      await ensureTrust(launcherDir);
    const r = await (await fetch(api('/start'), { method: 'POST', body: JSON.stringify({ dir: launcherDir, budget, ...settings, ...opts }) })).json();
    if (!r.ok) {
      if (localAccounts && /sign in/i.test(r.text ?? '')) openAccounts(provider);
      else alert(r.text ?? 'could not start');
    }
    return r.ok;
  } catch {
    alert('could not reach skylla');
    return false;
  }
}
document.getElementById('l-start').addEventListener('click', () => launch({ action: 'new' }));
if (window.skylla) {
  const pickBtn = document.getElementById('l-pick');
  pickBtn.hidden = false;
  pickBtn.addEventListener('click', async () => {
    const dir = await window.skylla.pickFolder();
    if (!dir) return;
    launcherDir = dir;
    loadLauncherRuns();
    refreshCatalog();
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
  document.getElementById('accounts-btn').hidden = s.launcher || !localAccounts;
  // titlebar controls that only make sense with a run going
  for (const id of ['active-provider', 'orch-model-label', 'orch-model', 'perm-mode-label', 'perm-mode', 'shell-btn', 'resume-btn'])
    document.getElementById(id).style.display = s.launcher ? 'none' : '';
  if (s.launcher && !launcherShown) {
    launcherDir = launcherDir ?? s.cwd;
    const saved = prefGet('skylla.launcherBudget');
    const cur = s.budget == null ? 'unlimited' : String(s.budget);
    budgetInput.value = s.budgetFromArgs ? cur : (saved || cur);
    budgetTouched = false;
    updateBudgetHint();
    const defaults = s.launcherDefaults ?? {};
    launcherProvider = defaults.provider ?? prefGet('skylla.launcherProvider') ?? 'claude';
    if (!['claude', 'openai'].includes(launcherProvider)) launcherProvider = 'claude';
    providerSelect.value = launcherProvider;
    refreshCatalog(defaults);
    loadLauncherRuns();
  }
  if (!s.launcher && launcherShown) {
    input.placeholder = CHAT_PLACEHOLDER;
    launcherDir = null;
  }
  launcherShown = s.launcher;
}

// start-card Effort / Mode rows (effort shared with the input-corner switcher)
export function setLauncherEffort(v) {
  launcherEffort = v;
  prefSet(preference('Effort'), v || null);
  for (const b of document.querySelectorAll('#l-efforts [data-e]')) b.classList.toggle('sel', b.dataset.e === v);
}
function renderEfforts() {
  const row = document.getElementById('l-efforts');
  for (const b of row.querySelectorAll('[data-e]')) b.remove();
  for (const effort of launcherEfforts()) {
    const b = button('e', effort, effort, () => { setLauncherEffort(launcherEffort === effort ? null : effort); updateModelBtn(); });
    b.classList.toggle('sel', launcherEffort === effort);
    row.append(b);
  }
}

function setLauncherMode(v) {
  launcherMode = v;
  for (const b of document.querySelectorAll('#l-modes [data-mode]')) b.classList.toggle('sel', b.dataset.mode === v);
}
for (const b of document.querySelectorAll('#l-modes [data-mode]'))
  b.addEventListener('click', () => {
    const v = b.dataset.mode;
    if (launcherProvider === 'claude' && v === 'bypassPermissions' && launcherMode !== v
      && !confirm('Bypass mode: every session runs any tool without asking (skylla\'s git guards still apply). Continue?')) return;
    setLauncherMode(v);
    if (launcherProvider !== 'openai' || v !== 'bypassPermissions') prefSet(preference('Mode'), v);
  });
