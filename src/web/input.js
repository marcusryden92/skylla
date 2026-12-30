import { COLOR, esc } from './util.js';
import { api } from './api.js';
import { input, mirror } from './dom.js';
import { lastState } from './render.js';
import { launch } from './launcher.js';
import { openRunsBrowser } from './modals.js';
import { permTarget } from './modelmenu.js';

// --- input: @mention highlighting + suggestion box ---
const suggest = document.getElementById('suggest');
let sugItems = [];
let sugSel = 0;

export function targets() {
  if (!lastState) return [];
  const all = [];
  if (lastState.orchestrator) all.push(lastState.orchestrator);
  all.push(...lastState.workers);
  return all;
}

function mentionToken() {
  // only while typing the target: "@" + partial token, no space yet
  const m = input.value.match(/^@(\S*)$/);
  return m ? m[1].toLowerCase() : null;
}

function updateMirror() {
  mirror.innerHTML = esc(input.value)
    .replace(/^(@\S*)/, '<span class="at">$1</span>')
    .replace(/^((?:<span class="at">@[^<]*<\/span>\s+)?)(\/\S+)/, '$1<span class="slash">$2</span>');
  autosize();
  mirror.scrollTop = input.scrollTop;
}

// grow with the text up to max-height (CSS; smaller when docked in a tile), then scroll
export function autosize() {
  input.style.height = 'auto';
  const max = parseFloat(getComputedStyle(input).maxHeight) || window.innerHeight * 0.4;
  // the mirror is what the user actually reads: size to whichever is taller
  const h = Math.max(input.scrollHeight, mirror.scrollHeight);
  input.style.height = Math.min(h, max) + 'px';
  input.style.overflowY = h > max ? 'auto' : 'hidden';
}
window.addEventListener('resize', autosize);

function updateSuggest() {
  const tok = mentionToken();
  if (tok === null) { suggest.style.display = 'none'; sugItems = []; return; }
  sugItems = targets().filter(t =>
    t.name.toLowerCase().startsWith(tok) ||
    (t.sessions ?? []).some(id => id.toLowerCase().startsWith(tok)));
  if (!sugItems.length) { suggest.style.display = 'none'; return; }
  sugSel = Math.min(sugSel, sugItems.length - 1);
  suggest.innerHTML = sugItems.map((t, i) => `
    <div class="item${i === sugSel ? ' sel' : ''}" data-i="${i}">
      <span class="tag" style="background:${COLOR[t.color] ?? '#8b949e'}">${esc(t.name)}</span>
      <span class="dim">${esc((t.sessions?.at(-1) ?? '').slice(0, 8))}</span>
      <span class="dim">${esc(t.label)} · ${esc(t.status)}</span>
    </div>`).join('');
  suggest.style.display = 'block';
  for (const el of suggest.querySelectorAll('.item')) {
    el.addEventListener('mousedown', e => { e.preventDefault(); pickSuggestion(+el.dataset.i); });
  }
}

function pickSuggestion(i) {
  const t = sugItems[i];
  if (!t) return;
  input.value = `@${t.name} `;
  suggest.style.display = 'none';
  sugItems = [];
  updateMirror();
  input.focus();
}

input.addEventListener('input', () => { sugSel = 0; updateMirror(); updateSuggest(); });
input.addEventListener('scroll', () => { mirror.scrollTop = input.scrollTop; });
input.addEventListener('blur', () => { suggest.style.display = 'none'; });

input.addEventListener('keydown', e => {
  const open = suggest.style.display === 'block' && sugItems.length;
  if (open && e.key === 'ArrowDown') { e.preventDefault(); sugSel = (sugSel + 1) % sugItems.length; return updateSuggest(); }
  if (open && e.key === 'ArrowUp')   { e.preventDefault(); sugSel = (sugSel - 1 + sugItems.length) % sugItems.length; return updateSuggest(); }
  if (open && (e.key === 'Tab' || e.key === 'Enter')) { e.preventDefault(); return pickSuggestion(sugSel); }
  if (e.key === 'Escape') { suggest.style.display = 'none'; sugItems = []; return; }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault(); // Shift+Enter inserts a newline instead
    // a pending question on the session this message would go to: the text is the answer
    const asker = permTarget();
    if (asker?.perm.questions) {
      const m = input.value.match(/^\s*@(\S+)\s+([\s\S]*)$/);
      const toAsker = m ? m[1].toLowerCase() === asker.name.toLowerCase() : asker.name === 'orch';
      const answer = (m ? m[2] : input.value).trim();
      if (toAsker && answer && !answer.startsWith('/')) { // slash commands still run as commands
        fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: '@' + asker.name + ' /answer ' + answer, requestId: asker.perm.id }) });
        input.value = '';
        updateMirror();
        return;
      }
    }
    if (/^\s*(@\S+\s*)?$/.test(input.value)) { // nothing typed: Enter = Allow
      const w = permTarget();
      if (w?.perm.questions) return; // a question needs an answer, not an allow
      if (w) {
        fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: '@' + w.name + ' /allow', requestId: w.perm.id }) });
        input.value = '';
        updateMirror();
      }
      return;
    }
    // "/resume" or "--resume" typed in the box: open the resume list instead of
    // sending it as a message (which would start a brand-new conversation)
    if (/^\s*(\/|--)resume\s*$/i.test(input.value)) {
      input.value = '';
      updateMirror();
      if (lastState?.launcher) document.getElementById('l-runs')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else if (lastState?.cwd) openRunsBrowser(lastState.cwd);
      return;
    }
    if (lastState?.launcher) {
      const task = input.value;
      launch({ action: 'new', task }).then(started => {
        if (started || input.value) return;
        input.value = task;
        updateMirror();
      });
    } else fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: input.value }) });
    input.value = '';
    updateMirror();
    suggest.style.display = 'none';
  }
});
