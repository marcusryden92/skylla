import { api } from './api.js';
import { input } from './dom.js';
import { panels } from './panel.js';
import { lastState } from './render.js';

// --- file/image upload: drop on a panel to target that worker, paste into the input ---
function uploadFile(f, target) {
  if (!lastState?.controls.upload) return;
  fetch(api(`/upload?name=${encodeURIComponent(f.name || 'pasted.png')}&target=${encodeURIComponent(target === 'orch' ? '' : (target || ''))}`),
    { method: 'POST', body: f });
}
document.addEventListener('dragover', e => {
  if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault();
});
document.addEventListener('drop', e => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  const pEl = e.target.closest?.('.panel');
  let target = '';
  if (pEl) for (const [n, p] of panels) if (p.el === pEl) target = n;
  for (const f of e.dataTransfer.files) uploadFile(f, target);
});
// attach button: picker -> upload to @target (or orchestrator)
const fileInput = document.getElementById('fileinput');
document.getElementById('attach').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const m = input.value.match(/^@(\S+)/);
  for (const f of fileInput.files) uploadFile(f, m?.[1] ?? '');
  fileInput.value = '';
  input.focus();
});

input.addEventListener('paste', e => {
  const files = e.clipboardData?.files;
  if (!files?.length) return;
  e.preventDefault();
  const m = input.value.match(/^@(\S+)/); // pasted while targeting @w1 -> upload goes to w1
  for (const f of files) uploadFile(f, m?.[1] ?? '');
});
