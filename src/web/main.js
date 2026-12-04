// Dashboard entry point: loads every module, then streams state from the server into render().
import { api } from './api.js';
import { maximized, toggleMax } from './panel.js';
import { render } from './render.js';
import { modal, qrModal, runsModal } from './modals.js';
import { procsModal } from './procs.js';
import { viewer } from './viewer.js';
import './layout.js';
import './statusbar.js';
import './tiles.js';
import './titlebar.js';
import './tabs.js';
import './settings.js';
import './input.js';
import './launcher.js';
import './planbar.js';
import './notify.js';
import './upload.js';
import './modelmenu.js';

// PWA wiring (dynamic so the manifest/icon URLs carry the auth token)
for (const [rel, href] of [['manifest', api('/manifest.json')], ['apple-touch-icon', api('/icon.png')]]) {
  const l = document.createElement('link');
  l.rel = rel; l.href = href;
  document.head.appendChild(l);
}

const offline = document.getElementById('flag-offline');
let _retryDelay = 2000;
function connect() {
  const es = new EventSource(api('/events'));
  es.onmessage = e => { offline.style.display = 'none'; render(JSON.parse(e.data)); };
  es.onopen = () => { _retryDelay = 2000; };
  es.onerror = () => { offline.style.display = ''; es.close(); setTimeout(connect, _retryDelay); _retryDelay = Math.min(_retryDelay * 2, 30000); };
}
connect();

// Esc: close viewer, else modal, else un-maximize
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!viewer.hidden) { viewer.hidden = true; return; }
  if (!qrModal.hidden) { qrModal.hidden = true; return; }
  if (!procsModal.hidden) { procsModal.hidden = true; return; }
  if (!runsModal.hidden) { runsModal.hidden = true; return; }
  if (!modal.hidden) { modal.hidden = true; return; }
  if (maximized) toggleMax(maximized);
});
