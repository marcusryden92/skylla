// Dialogs: Open Folder, remote tunnel + QR code, and the runs browser.
import { api } from './api.js';
import { lastState } from './render.js';
import { ensureTrust, runRowHtml } from './launcher.js';

// Open Folder: Electron-only (needs the native directory picker).
// Picker -> modal: choose model + new window or reuse this one.
const openBtn = document.getElementById('open-folder');
export const modal = document.getElementById('modal');
let modalDir = null;
if (window.skylla) {
  openBtn.hidden = false;
  openBtn.addEventListener('click', async () => {
    const dir = await window.skylla.pickFolder();
    if (!dir) return;
    await ensureTrust(dir);
    modalDir = dir;
    document.getElementById('modal-dir').textContent = dir;
    // default to whatever this window's orchestrator is currently running
    document.getElementById('modal-model').value = document.getElementById('orch-model').value || 'auto';
    modal.hidden = false;
  });
}
function doOpen(mode) {
  fetch(api('/open'), { method: 'POST', body: JSON.stringify({
    dir: modalDir, model: document.getElementById('modal-model').value, mode,
  })});
  modal.hidden = true;
}
document.getElementById('modal-new').addEventListener('click', () => doOpen('new'));
// Remote button: start the tunnel mid-run; QR takes over once the URL exists
export const remoteBtn = document.getElementById('remote-btn');
remoteBtn.addEventListener('click', async () => {
  const r = await (await fetch(api('/remote'), { method: 'POST' })).json();
  if (!r.ok) alert(r.text);
});

// --- remote QR: scan the dashboard URL with a phone ---
export const qrModal = document.getElementById('qrmodal');
export const qrBtn = document.getElementById('qr-btn');
let qrLibLoading = null;
qrBtn.addEventListener('click', async () => {
  if (!lastState?.remoteUrl) return;
  if (typeof qrcode === 'undefined') {
    qrLibLoading ??= new Promise(ok => {
      const s = document.createElement('script');
      s.src = api('/qrlib.js');
      s.onload = ok;
      document.head.appendChild(s);
    });
    await qrLibLoading;
  }
  const qr = qrcode(0, 'M');
  qr.addData(lastState.remoteUrl);
  qr.make();
  document.getElementById('qr-img').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0 });
  document.getElementById('qr-url').textContent = lastState.remoteUrl;
  qrModal.hidden = false;
});
qrModal.addEventListener('click', () => { qrModal.hidden = true; });

// --- runs browser: pick any run of a folder to resume (new window) ---
export const runsModal = document.getElementById('runsmodal');
document.getElementById('runs-cancel').addEventListener('click', () => { runsModal.hidden = true; });
export async function openRunsBrowser(dir) {
  document.getElementById('runs-dir').textContent = dir;
  const list = document.getElementById('runs-list');
  list.innerHTML = '<div class="dim">loading…</div>';
  runsModal.hidden = false;
  const runs = await (await fetch(api(`/runs?dir=${encodeURIComponent(dir)}`))).json();
  if (!runs.length) { list.innerHTML = '<div class="dim">no runs in this folder yet</div>'; return; }
  list.innerHTML = runs.map((r, i) => runRowHtml(r, i, 'run-row lrun')).join('');
  for (const row of list.querySelectorAll('.run-row')) {
    row.addEventListener('click', () => {
      fetch(api('/open'), { method: 'POST', body: JSON.stringify({ dir, mode: 'resume', runId: row.dataset.id }) });
      runsModal.hidden = true;
    });
  }
}
document.getElementById('modal-resume').addEventListener('click', () => {
  modal.hidden = true;
  openRunsBrowser(modalDir);
});
// titlebar Resume: browse this folder's runs
document.getElementById('resume-btn').addEventListener('click', () => {
  if (lastState?.cwd) openRunsBrowser(lastState.cwd);
});
document.getElementById('modal-here').addEventListener('click', () => doOpen('current'));
document.getElementById('modal-cancel').addEventListener('click', () => { modal.hidden = true; });
