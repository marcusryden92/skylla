// Titlebar controls that message the backend: restart, orchestrator model, permission mode.
import { api } from './api.js';
import { lastState } from './render.js';

document.getElementById('restart-btn').addEventListener('click', () =>
  fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: '/restart' }) }));

// Orchestrator model dropdown: swap mid-run via handoff (same path as "@orch /model X").
document.getElementById('orch-model').addEventListener('change', e => {
  fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `@orch /model ${e.target.value}` }) });
  e.target.blur();
});

export const MODE_LABEL = { manual: 'ask all', acceptEdits: 'accept edits', auto: 'auto', bypassPermissions: 'bypass' };
document.getElementById('perm-mode').addEventListener('change', e => {
  const mode = e.target.value;
  if (mode === 'bypassPermissions' && !confirm('Bypass mode: every session runs any tool without asking (skylla\'s git guards still apply). Continue?')) {
    e.target.value = lastState?.permMode ?? 'acceptEdits';
  } else {
    fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `/mode ${mode}` }) });
  }
  e.target.blur();
});
