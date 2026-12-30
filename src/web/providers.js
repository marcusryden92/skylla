import { api } from './api.js';

export async function fetchCatalog(provider, dir) {
  const query = new URLSearchParams({ provider, dir });
  const response = await fetch(api('/catalog?' + query));
  if (!response.ok) throw new Error('Could not load provider settings.');
  const catalog = await response.json();
  if (!catalog.ok) throw new Error(catalog.text);
  return catalog;
}

export const modeLabels = {
  manual: 'Ask all', acceptEdits: 'Accept edits', auto: 'Auto', bypassPermissions: 'Bypass',
};

export function fillSelect(select, entries, value) {
  const signature = JSON.stringify(entries);
  if (select.dataset.options !== signature) {
    select.replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
    select.dataset.options = signature;
  }
  if (value != null && [...select.options].some(option => option.value === value)) select.value = value;
}
