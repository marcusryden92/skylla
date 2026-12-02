import { prefGet, prefSet } from './api.js';

// --- appearance settings (⚙): theme + line-width cap, persisted via prefs ---
const settings = { theme: 'cool', colw: '' };
settings.theme = prefGet('skylla.theme') || 'cool';
settings.colw = prefGet('skylla.colw') || '';
const settingsMenu = document.getElementById('settingsmenu');
function applySettings() {
  document.body.classList.toggle('warm', settings.theme === 'warm');
  window.skylla?.setTheme?.(settings.theme); // Electron: native caption buttons follow
  document.body.style.setProperty('--colw', settings.colw ? settings.colw + 'ch' : 'none');
  for (const b of settingsMenu.querySelectorAll('button'))
    b.classList.toggle('cur', settings[b.dataset.k] === b.dataset.v);
}
applySettings();
for (const b of settingsMenu.querySelectorAll('button'))
  b.addEventListener('click', () => {
    settings[b.dataset.k] = b.dataset.v;
    prefSet('skylla.' + (b.dataset.k === 'theme' ? 'theme' : 'colw'), b.dataset.v);
    applySettings();
  });
document.getElementById('settings-btn').addEventListener('click', e => {
  e.stopPropagation();
  settingsMenu.hidden = !settingsMenu.hidden;
});
document.addEventListener('click', e => {
  if (!settingsMenu.hidden && !settingsMenu.contains(e.target)) settingsMenu.hidden = true;
});
