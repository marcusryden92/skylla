import { api } from './api.js';
import { accountStatus, openAccounts } from './accounts.js';
import { fetchCatalog } from './providers.js';

const dialog = document.getElementById('provider-switch');
const title = document.getElementById('provider-switch-title');
const caption = document.getElementById('switch-caption');
const model = document.getElementById('switch-model');
const handoff = document.getElementById('switch-handoff');
const error = document.getElementById('switch-error');
const accounts = document.getElementById('switch-accounts');
const confirm = document.getElementById('switch-confirm');
let preview;
let revision = 0;
let submitting = false;

function updateConfirm() {
  confirm.disabled = submitting || model.disabled || !handoff.value.trim();
}

async function loadModels() {
  const version = ++revision;
  const data = preview;
  model.replaceChildren();
  model.disabled = true;
  updateConfirm();
  error.textContent = 'Checking destination account…';
  try {
    const status = await accountStatus(data.provider);
    if (!dialog.open || version !== revision) return;
    accounts.hidden = status === 'signed-in';
    if (status !== 'signed-in') {
      error.textContent = status === 'missing' ? 'Install the destination CLI before continuing.'
        : status === 'paused' ? 'Codex is paused in this Skylla instance.' : 'Sign in to the destination provider to continue.';
      return;
    }
    const catalog = await fetchCatalog(data.provider);
    if (!dialog.open || version !== revision) return;
    const allowed = catalog.models.filter(item => data.budget == null || item.priced);
    if (!allowed.length) {
      error.textContent = 'No models are available with the remaining budget.';
      return;
    }
    for (const item of allowed) model.add(new Option(item.label, item.id, false, !!item.isDefault));
    model.disabled = false;
    error.textContent = '';
  } catch (e) {
    if (dialog.open && version === revision) error.textContent = e.message;
  }
  updateConfirm();
}

export async function openProviderSwitch() {
  if (dialog.open || submitting) return;
  preview = null;
  model.disabled = handoff.disabled = true;
  model.replaceChildren();
  handoff.value = '';
  accounts.hidden = true;
  title.textContent = 'Switch provider';
  caption.textContent = '';
  error.textContent = 'Preparing handoff…';
  updateConfirm();
  dialog.showModal();
  const version = ++revision;
  try {
    const result = await (await fetch(api('/provider-continuation'))).json();
    if (!dialog.open || version !== revision) return;
    if (!result.ok) {
      error.textContent = result.text;
      return;
    }
    preview = result;
    title.textContent = result.provider === 'claude' ? 'Continue with Claude Code' : 'Continue with OpenAI Codex';
    const budget = result.budget === null ? 'Unlimited budget' : `${result.budget.toFixed(2)}eq remaining`;
    caption.textContent = `The original run stays resumable. The continuation starts in Ask all mode. ${budget}.`;
    handoff.value = result.draft;
    handoff.disabled = false;
    await loadModels();
  } catch {
    if (dialog.open && version === revision) error.textContent = 'Could not load the handoff.';
  }
}

handoff.addEventListener('input', updateConfirm);
accounts.addEventListener('click', () => openAccounts(preview?.provider));
document.addEventListener('skylla-account-connected', event => {
  if (dialog.open && preview?.provider === event.detail) loadModels();
});
document.getElementById('accounts').addEventListener('close', () => {
  if (dialog.open && preview && !accounts.hidden) loadModels();
});

confirm.addEventListener('click', async () => {
  const { sourceId, provider } = preview;
  submitting = true;
  updateConfirm();
  error.textContent = 'Switching provider…';
  try {
    const response = await fetch(api('/provider-continuation'), {
      method: 'POST', body: JSON.stringify({ runId: sourceId, provider, model: model.value, handoff: handoff.value }),
    });
    const result = await response.json();
    if (result.ok) dialog.close();
    else {
      error.textContent = result.text;
      accounts.hidden = !result.signIn;
    }
  } catch { error.textContent = 'Could not switch providers. Check the current run before retrying.'; }
  finally {
    submitting = false;
    updateConfirm();
  }
});

dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') event.stopPropagation();
});
dialog.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
dialog.querySelector('form').addEventListener('submit', event => { if (submitting) event.preventDefault(); });
