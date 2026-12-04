import { prefGet, prefSet } from './api.js';

// --- appearance settings (⚙): theme, UI font, line-width cap, persisted via prefs ---
// font: '' = default Cascadia stack; others map to body.font-<value> in styles.css
const fontSel = document.getElementById('font-sel');
const settings = {
  theme: prefGet('skylla.theme') || 'cool',
  font: prefGet('skylla.font') || '',
  colw: prefGet('skylla.colw') || '',
};
const settingsMenu = document.getElementById('settingsmenu');
function applySettings() {
  document.body.classList.toggle('warm', settings.theme === 'warm');
  document.body.classList.toggle('neutral', settings.theme === 'neutral');
  window.skylla?.setTheme?.(settings.theme); // Electron: native caption buttons follow
  for (const o of fontSel.options)
    if (o.value) document.body.classList.toggle('font-' + o.value, settings.font === o.value);
  fontSel.value = settings.font;
  if (fontSel.selectedIndex < 0) fontSel.value = ''; // saved font no longer offered: show the default
  document.body.style.setProperty('--colw', settings.colw ? settings.colw + 'ch' : 'none');
  for (const b of settingsMenu.querySelectorAll('button'))
    b.classList.toggle('cur', settings[b.dataset.k] === b.dataset.v);
}
applySettings();
for (const b of settingsMenu.querySelectorAll('button'))
  b.addEventListener('click', () => {
    settings[b.dataset.k] = b.dataset.v;
    prefSet('skylla.' + b.dataset.k, b.dataset.v);
    applySettings();
  });
fontSel.addEventListener('change', () => {
  settings.font = fontSel.value;
  prefSet('skylla.font', fontSel.value);
  applySettings();
});
document.getElementById('settings-btn').addEventListener('click', e => {
  e.stopPropagation();
  settingsMenu.hidden = !settingsMenu.hidden;
});
document.addEventListener('click', e => {
  if (!settingsMenu.hidden && !settingsMenu.contains(e.target)) settingsMenu.hidden = true;
});
