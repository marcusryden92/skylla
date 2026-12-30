import { api } from './api.js';

export async function fetchCatalog(provider, dir) {
  const query = new URLSearchParams({ provider });
  if (dir != null) query.set('dir', dir);
  const response = await fetch(api('/catalog?' + query));
  if (!response.ok) throw new Error('Could not load provider settings.');
  const catalog = await response.json();
  if (!catalog.ok) throw new Error(catalog.text);
  return catalog;
}

const modeLabels = {
  manual: 'Ask all', acceptEdits: 'Accept edits', auto: 'Auto', bypassPermissions: 'Bypass',
};

export function modeLabel(provider, id) {
  if (provider === 'openai' && id === 'manual') return 'Ask before edits';
  return modeLabels[id] ?? id;
}

export const codexModeHint = 'Only Bypass allows commands. Select it before starting or resuming a run. Plan approval is separate.';

export function confirmCodexBypass(dir) {
  return confirm(`Enable Codex Bypass in ${dir}?\n\nThe orchestrator and all workers can run commands and edit files without asking. Commands run with your account’s access, including outside this folder and on the network. Only enable this for trusted projects.`);
}

export function fillSelect(select, entries, value) {
  const signature = JSON.stringify(entries);
  if (select.dataset.options !== signature) {
    select.replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
    select.dataset.options = signature;
  }
  if (value != null && [...select.options].some(option => option.value === value)) select.value = value;
}
