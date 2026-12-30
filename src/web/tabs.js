import { esc } from './util.js';
import { api } from './api.js';

// --- folder tabs: one per running skylla instance (local clients only) ---
const tabsEl = document.getElementById('tabs');
async function refreshTabs() {
  let list;
  try {
    const r = await fetch(api('/instances'));
    if (!r.ok) throw 0;
    list = await r.json();
  } catch { list = []; }
  tabsEl.hidden = !Array.isArray(list) || list.length < 2;
  if (tabsEl.hidden) { tabsEl.innerHTML = ''; return; }
  const base = c => String(c ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(c ?? '');
  const counts = {};
  for (const i of list) counts[base(i.cwd)] = (counts[base(i.cwd)] ?? 0) + 1;
  tabsEl.innerHTML = list.map((i, n) => {
    const label = base(i.cwd) + (counts[base(i.cwd)] > 1 ? ':' + i.port : '');
    return '<div class="tab' + (i.self ? ' cur' : '') + '" data-n="' + n + '" title="' + esc((i.provider === 'openai' ? 'Codex · ' : 'Claude · ') + String(i.cwd ?? '')) + '">'
      + '<span>' + esc(label) + '</span><button class="tabx" title="close this instance">✕</button></div>';
  }).join('');
  for (const x of tabsEl.querySelectorAll('.tabx')) {
    const i = list[x.parentElement.dataset.n];
    x.addEventListener('click', e => { e.stopPropagation(); closeInstance(i); });
  }
  for (const b of tabsEl.querySelectorAll('.tab:not(.cur)')) {
    const i = list[b.dataset.n];
    b.addEventListener('click', () => {
      location.href = 'http://' + location.hostname + ':' + encodeURIComponent(i.port) + '/?t=' + encodeURIComponent(i.token);
    });
  }
}
async function closeInstance(i) {
  const behavior = i.provider === 'openai' ? 'Active Codex turns will stop. Use Resume to reopen saved context.'
    : 'Its sessions keep running in their hosts and can be resumed later.';
  if (!confirm('Close the skylla instance for ' + i.cwd + '? ' + behavior)) return;
  try {
    // no custom headers: stays a CORS "simple request", so no preflight is needed
    const r = await fetch('http://127.0.0.1:' + encodeURIComponent(i.port) + '/quit?t=' + encodeURIComponent(i.token), { method: 'POST' });
    if (!(await r.json()).ok) throw 0;
  } catch {
    alert('Could not close that instance. If it is running an older backend, restart it first.');
    return refreshTabs();
  }
  if (i.self) {
    const msg = document.createElement('div');
    msg.id = 'closed';
    msg.textContent = 'This skylla instance is closed. You can close this window.';
    document.body.append(msg);
  }
  refreshTabs();
}
refreshTabs();
setInterval(refreshTabs, 15000);
