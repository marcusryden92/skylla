import { esc } from './util.js';
import { api } from './api.js';
import { input, mirror } from './dom.js';
import { lastState } from './render.js';
import { targets, autosize } from './input.js';
import { CHAT_PLACEHOLDER, launcherModel, setLauncherModel, launcherEffort, setLauncherEffort } from './launcher.js';

// --- model / effort switcher (button left of the paperclip) ---
// Acts on the @target in the input (or the orchestrator); on the start screen it
// picks the model/effort for the new run instead.
const modelBtn = document.getElementById('modelbtn');
const modelMenu = document.getElementById('modelmenu');
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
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
  const hint = w ? 'Enter to allow ' + w.name + ': [' + w.perm.tool + '] ' + permDetail(w.perm.detail).slice(0, 80) : CHAT_PLACEHOLDER;
  if (input.placeholder !== hint) input.placeholder = hint;
}

export function updateModelBtn() {
  updatePermHint();
  let label;
  if (lastState?.launcher) label = launcherModel + (launcherEffort ? ' · ' + launcherEffort : '');
  else {
    const t = switchTarget();
    if (!t) { modelBtn.hidden = true; fitInputPadding(); return; }
    label = (t.label ?? '?') + (t.effort ? ' · ' + t.effort : '');
  }
  modelBtn.hidden = false;
  if (modelBtn.textContent !== label + ' ▾') { modelBtn.textContent = label + ' ▾'; fitInputPadding(); }
}

// keep typed text clear of the two buttons; #mirror must wrap identically
function fitInputPadding() {
  const pad = (modelBtn.hidden ? 0 : modelBtn.offsetWidth + 8) + 38;
  input.style.paddingRight = pad + 'px';
  mirror.style.paddingRight = pad + 'px';
  autosize();
}

function renderModelMenu() {
  const launcher = !!lastState?.launcher;
  const t = switchTarget();
  const curModel = launcher ? launcherModel : t?.label;
  const curEffort = launcher ? launcherEffort : t?.effort;
  const title = launcher ? 'New run' : (t?.name ?? '?') + ' · ' + (t?.label ?? '?');
  const opts = (list, cur, kind) => list.map(v =>
    '<button class="mm-opt' + (v === cur ? ' cur' : '') + '" data-kind="' + kind + '" data-v="' + v + '">' + v + '</button>').join('');
  modelMenu.innerHTML =
    '<div class="mm-title">' + esc(title) + '</div>'
    + '<div class="mm-sec">Model</div><div class="mm-row">' + opts(launcher ? [...MODELS.slice(1), 'auto'] : MODELS, curModel, 'model') + '</div>'
    + (launcher ? '' : '<label><input type="checkbox" id="mm-fresh"' + (freshSwitch ? ' checked' : '') + '> fresh session (handoff) instead of keeping the conversation</label>')
    + '<div class="mm-sec">Effort</div><div class="mm-row">' + opts(EFFORTS, curEffort, 'effort') + '</div>'
    + (launcher ? '' : '<div class="mm-hint">Effort reopens the same session; the conversation is kept.</div>');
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
