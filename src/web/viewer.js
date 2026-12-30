import { esc, md } from './util.js';
import { api } from './api.js';

// --- viewer overlay: transcripts + diffs ---
export const viewer = document.getElementById('viewer');
const viewerBody = document.getElementById('viewer-body');
const viewerTitle = document.getElementById('viewer-title');
const viewerActions = document.getElementById('viewer-actions');
document.getElementById('viewer-close').addEventListener('click', () => { viewer.hidden = true; });

export async function openTranscript(name) {
  viewerTitle.textContent = `${name} — transcript`;
  viewerActions.innerHTML = '';
  viewerBody.textContent = 'loading...';
  viewer.hidden = false;
  const r = await (await fetch(api(`/transcript?name=${encodeURIComponent(name)}`))).json();
  if (!r.ok) { viewerBody.textContent = r.text; return; }
  if (r.format === 'text') {
    const transcript = document.createElement('pre');
    transcript.style.whiteSpace = 'pre-wrap';
    transcript.textContent = r.text || '(empty)';
    viewerBody.replaceChildren(transcript);
    viewerBody.scrollTop = viewerBody.scrollHeight;
    return;
  }
  const out = [];
  for (const ln of r.text.split('\n')) {
    let ev; try { ev = JSON.parse(ln); } catch { continue; }
    if (ev.type === 'user') {
      const c = ev.message?.content;
      if (typeof c === 'string') out.push(`<div class="t-user">&gt; ${md(esc(c))}</div>`);
      else for (const b of c ?? []) {
        if (b.type === 'text') out.push(`<div class="t-user">&gt; ${md(esc(b.text))}</div>`);
        else if (b.type === 'tool_result') {
          const txt = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
          out.push(`<div class="t-res">⇠ ${esc(String(txt).slice(0, 400))}</div>`);
        }
      }
    } else if (ev.type === 'assistant') {
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'text' && b.text) out.push(`<div>${md(esc(b.text))}</div>`);
        else if (b.type === 'tool_use') out.push(`<div class="t-tool">[${esc(b.name)}] ${esc(JSON.stringify(b.input ?? {}).slice(0, 300))}</div>`);
      }
    } else if (ev.type === 'result') {
      out.push(`<div class="t-res">— result: $${ev.total_cost_usd ?? '?'} ${ev.is_error ? '(error)' : ''}</div>`);
    }
  }
  viewerBody.innerHTML = out.join('') || '(empty)';
  viewerBody.scrollTop = viewerBody.scrollHeight;
}

function renderDiffText(text) {
  return text.split('\n').map(l => {
    const cls = l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') ? 'd-file'
              : l.startsWith('@@') ? 'd-hunk'
              : l.startsWith('+') ? 'd-add'
              : l.startsWith('-') ? 'd-del' : '';
    return `<div class="${cls}">${esc(l) || '&nbsp;'}</div>`;
  }).join('');
}

export async function openDiff(name) {
  viewerTitle.textContent = `${name} — branch diff (skylla/${name})`;
  viewerActions.innerHTML = '';
  viewerBody.textContent = 'loading...';
  viewer.hidden = false;
  const r = await (await fetch(api(`/diff?name=${encodeURIComponent(name)}`))).json();
  viewerBody.innerHTML = r.ok ? renderDiffText(r.text) : esc(r.text);
  if (!r.ok) return;
  const mk = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', fn);
    viewerActions.appendChild(b);
  };
  mk('Merge', async () => {
    if (!confirm(`Merge skylla/${name} into the main working tree?`)) return;
    const m = await (await fetch(api(`/merge?name=${encodeURIComponent(name)}`), { method: 'POST' })).json();
    viewerBody.innerHTML = `<div class="${m.ok ? 'd-add' : 'd-del'}">${esc(m.text)}</div>`;
    viewerActions.innerHTML = '';
  });
  mk('Discard', async () => {
    if (!confirm(`Discard branch skylla/${name} and its worktree? This deletes the worker's changes.`)) return;
    const m = await (await fetch(api(`/discard?name=${encodeURIComponent(name)}`), { method: 'POST' })).json();
    viewerBody.innerHTML = `<div class="${m.ok ? 'd-add' : 'd-del'}">${esc(m.text)}</div>`;
    viewerActions.innerHTML = '';
  });
}
