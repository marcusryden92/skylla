import { api } from './api.js';

const dialog = document.getElementById('accounts');
const accountsButton = document.getElementById('accounts-btn');
const rows = [...dialog.querySelectorAll('[data-account]')];
const hints = {
  'signed-in': 'Signed in',
  'signed-out': 'Signed out',
  missing: 'Install the provider CLI to sign in.',
  paused: 'Codex is paused in this Skylla instance.',
  pending: 'Complete sign-in in your browser.',
  failed: 'Sign-in did not finish. Retry here or use the provider CLI.',
  unknown: 'Could not check sign-in status.',
};
let poll;
let view = 0;

export const localAccounts = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
accountsButton.hidden = !localAccounts;

export async function accountStatus(provider, start = false) {
  const response = await fetch(api('/provider-auth?' + new URLSearchParams({ provider })), {
    method: start ? 'POST' : 'GET', cache: 'no-store',
  });
  if (!response.ok) return 'unknown';
  const { status } = await response.json();
  return Object.hasOwn(hints, status) ? status : 'unknown';
}

function showStatus(row, status) {
  const previous = row.dataset.status;
  row.dataset.status = status;
  row.querySelector('[role=status]').textContent = hints[status];
  row.querySelector('button').disabled = ['signed-in', 'missing', 'paused', 'pending'].includes(status);
  if (status === 'signed-in' && ['signed-out', 'pending', 'failed', 'unknown'].includes(previous)) {
    document.dispatchEvent(new CustomEvent('skylla-account-connected', { detail: row.dataset.account }));
  }
}

function scheduleRefresh() {
  clearTimeout(poll);
  if (dialog.open && rows.some(row => row.dataset.status === 'pending')) poll = setTimeout(refresh, 1200);
}

async function update(row, start) {
  const version = view;
  const request = String(Number(row.dataset.request ?? 0) + 1);
  row.dataset.request = request;
  const status = await accountStatus(row.dataset.account, start).catch(() => 'unknown');
  if (dialog.open && version === view && row.dataset.request === request) showStatus(row, status);
}

async function refresh() {
  await Promise.all(rows.filter(row => row.dataset.starting !== 'true').map(row => update(row, false)));
  scheduleRefresh();
}

for (const row of rows) {
  row.querySelector('button').addEventListener('click', async () => {
    row.dataset.starting = 'true';
    showStatus(row, 'pending');
    await update(row, true);
    delete row.dataset.starting;
    scheduleRefresh();
  });
}

export function openAccounts(provider) {
  if (!localAccounts) return;
  if (!dialog.open) {
    view++;
    for (const row of rows) {
      row.querySelector('[role=status]').textContent = 'Checking sign-in…';
      row.querySelector('button').disabled = true;
    }
    const selected = rows.find(row => row.dataset.account === provider);
    if (selected) dialog.querySelector('.account-head').after(selected);
    dialog.showModal();
  }
  refresh();
}

accountsButton.addEventListener('click', () => openAccounts());
dialog.addEventListener('close', () => clearTimeout(poll));
dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') event.stopPropagation();
});
window.addEventListener('focus', () => { if (dialog.open) refresh(); });
