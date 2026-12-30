import { esc } from './util.js';
import { api } from './api.js';
import { input } from './dom.js';
import { lastState } from './render.js';
import { targets } from './input.js';
import { CHAT_PLACEHOLDER, launcherModel, launcherModels, launcherEfforts, launcherProvider,
  setLauncherModel, launcherEffort, setLauncherEffort } from './launcher.js';
import { localAccounts } from './accounts.js';
import { openProviderSwitch } from './provider-switch.js';

// --- model / effort switcher (button left of the paperclip) ---
// Acts on the @target in the input (or the orchestrator); on the start screen it
// picks the model/effort for the new run instead.
const modelBtn = document.getElementById('modelbtn');
const modelMenu = document.getElementById('modelmenu');
let freshSwitch = false;

function switchTarget() {
  if (lastState?.launcher) return null;
  const m = input.value.match(/^@(\S+)/);
  const all = targets();
  if (m) {
    const tok = m[1].toLowerCase();
    const t = all.find(t => t.name.toLowerCase() === tok || (t.sessions ?? []).some(id => id.toLowerCase().startsWith(tok)));
    if (t) return t;
  }
  return lastState?.orchestrator ?? null;
}

// Which pending permission prompt Enter would answer: the @target's, else the first panel's.
export function permTarget() {
  if (!lastState || lastState.launcher) return null;
  const all = [...(lastState.orchestrator ? [lastState.orchestrator] : []), ...lastState.workers];
  if (/^@\S+/.test(input.value)) { const t = switchTarget(); return t?.perm ? t : null; } // explicit target: only that one
  return all.find(w => w.perm) ?? null;
}

// '{"command":"npm test"}' -> 'npm test' (detail is a truncated JSON dump)
function permDetail(d) {
  const m = String(d).match(/"(?:command|file_path|url|pattern)":"((?:[^"\\]|\\.)*)/);
  return (m ? m[1].replace(/\\"/g, '"') : String(d)).replace(/\s+/g, ' ');
}

function updatePermHint() {
  if (!lastState || lastState.launcher) return;
  const w = permTarget();
  const hint = w?.perm.questions ? w.name + ' asks: ' + w.perm.detail.slice(0, 90) + '  (pick on its tile, or type an answer)'
    : w ? 'Enter to allow ' + w.name + ': [' + w.perm.tool + '] ' + permDetail(w.perm.detail).slice(0, 80) : CHAT_PLACEHOLDER;
  if (input.placeholder !== hint) input.placeholder = hint;
}

export function updateModelBtn() {
  updatePermHint();
  let label;
  if (lastState?.launcher) label = launcherModel + (launcherEffort ? ' · ' + launcherEffort : '');
  else {
    const t = switchTarget();
    if (!t) { modelBtn.hidden = true; return; }
    label = (t.label ?? '?') + (t.effort ? ' · ' + t.effort : '');
  }
  modelBtn.hidden = false;
  if (modelBtn.textContent !== label + ' ▾') modelBtn.textContent = label + ' ▾';
}

function renderModelMenu() {
  const launcher = !!lastState?.launcher;
  const t = switchTarget();
  const provider = launcher ? launcherProvider : t?.provider;
  const curModel = launcher ? launcherModel : provider === 'openai' ? t?.model : t?.label;
  const curEffort = launcher ? launcherEffort : t?.effort;
  const title = launcher ? 'New run' : (t?.name ?? '?') + ' · ' + (t?.label ?? '?');
  const catalog = lastState?.catalog ?? [];
  const models = launcher ? launcherModels() : t?.controls.model ? catalog.map(m => m.id) : [];
  const efforts = launcher ? launcherEfforts() : t?.controls.effort ? catalog.find(m => m.id === curModel)?.efforts ?? [] : [];
  const opts = (list, cur, kind) => list.map(v =>
    '<button class="mm-opt' + (v === cur ? ' cur' : '') + '" data-kind="' + kind + '" data-v="' + esc(v) + '">' + esc(v) + '</button>').join('');
  modelMenu.innerHTML =
    '<div class="mm-title">' + esc(title) + '</div>'
    + '<div class="mm-sec">Model</div><div class="mm-row">' + (opts(models, curModel, 'model') || 'Unavailable') + '</div>'
    + (launcher ? '' : provider === 'openai' ? '<div class="mm-hint">Model changes open a fresh thread through handoff.</div>'
      : '<label><input type="checkbox" id="mm-fresh"' + (freshSwitch ? ' checked' : '') + '> switch through a fresh session handoff</label>')
    + '<div class="mm-sec">Effort</div><div class="mm-row">' + (opts(efforts, curEffort, 'effort') || 'Unavailable') + '</div>'
    + (launcher ? '' : '<div class="mm-hint">' + (provider === 'openai' ? 'Effort applies to the next turn.' : 'Effort reopens the same conversation.') + '</div>')
    + (localAccounts && t?.name === 'orch' ? '<button class="lbtn" id="mm-provider-switch">Switch provider…</button>' : '');
  modelMenu.querySelector('#mm-provider-switch')?.addEventListener('click', () => {
    closeModelMenu();
    openProviderSwitch();
  });
  modelMenu.querySelector('#mm-fresh')?.addEventListener('change', e => { freshSwitch = e.target.checked; });
  for (const b of modelMenu.querySelectorAll('.mm-opt')) b.addEventListener('click', () => pickModelOpt(b.dataset.kind, b.dataset.v));
}

function pickModelOpt(kind, v) {
  closeModelMenu();
  if (lastState?.launcher) {
    if (kind === 'model') setLauncherModel(v);
    else setLauncherEffort(launcherEffort === v ? null : v); // click again = back to default
    return updateModelBtn();
  }
  const t = switchTarget();
  if (!t) return;
  const cmd = kind === 'model' ? (freshSwitch ? '/handoff ' : '/model ') + v : '/effort ' + v;
  fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: '@' + t.name + ' ' + cmd }) });
}

function closeModelMenu() { modelMenu.hidden = true; modelBtn.classList.remove('open'); }
modelBtn.addEventListener('mousedown', e => e.preventDefault()); // keep focus in the input
modelBtn.addEventListener('click', () => {
  if (!modelMenu.hidden) return closeModelMenu();
  renderModelMenu();
  modelMenu.hidden = false;
  modelBtn.classList.add('open');
});
document.addEventListener('mousedown', e => {
  if (!modelMenu.hidden && !modelMenu.contains(e.target) && e.target !== modelBtn) closeModelMenu();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modelMenu.hidden) closeModelMenu(); });
input.addEventListener('input', updateModelBtn);
