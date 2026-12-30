// Session panels: one tile per worker, its line rendering, scrollback and pinned message.
import { COLOR, esc, md } from './util.js';
import { api } from './api.js';
import { grid } from './dom.js';
import { applyDrop, dropHint, showDropHint } from './layout.js';
import { lastState, render } from './render.js';
import { MODE_LABEL } from './titlebar.js';
import { targets } from './input.js';
import { openTranscript, openDiff } from './viewer.js';

// @@DIRECTIVE line. Long ones (spawn prompts, plans) start collapsed to a summary:
// name · model · first words of the prompt/summary, with a chevron to expand.
// Uses the same toggle set as long user messages; for directives membership = expanded.
function cmdHtml(kind, args) {
  const tag = '<span class="cmdname">@@' + kind + '</span> ';
  if (args.length <= 160) return '<div class="line cmd">' + tag + '<span class="cmdargs">' + esc(args) + '</span></div>';
  const k = 'c' + args.length + '_' + args.slice(0, 40).replace(/[^a-zA-Z0-9]/g, '');
  const open = collapsedMsgs.has(k);
  let body;
  if (open) body = '<span class="cmdargs">' + esc(args) + '</span>';
  else {
    let j = null;
    try { j = JSON.parse(args); } catch { /* not JSON: summarize the raw text */ }
    const who = j ? [j.name, j.model].filter(Boolean).join(' · ') : '';
    const what = j ? (j.prompt ?? j.summary ?? j.reason ?? '') : args;
    const extra = Array.isArray(j?.workers) && j.workers.length
      ? j.workers.map(w => [w?.name, w?.model].filter(Boolean).join(' · ')).join(', ') + ' · ' : '';
    body = (who ? '<span class="cmdmeta">' + esc(who) + '</span> · ' : '') + '<span class="cmdargs">' + esc(extra + String(what).replace(/\s+/g, ' ')) + '</span>';
  }
  return '<div class="line cmd long' + (open ? '' : ' collapsed') + '">'
    + '<button class="msgtoggle" data-k="' + k + '" title="' + (open ? 'collapse' : 'expand') + '">' + (open ? '▾' : '▸') + '</button>'
    + '<span class="cmdbody">' + tag + body + '</span></div>';
}

function lineHtml(l) {
  const d = l.match(/^@@(SPAWN|SEND|KILL|DONE|ESCALATE|HANDOFF|PLAN)\s*([\s\S]*)$/);
  if (d) return cmdHtml(d[1], d[2]);
  if (l.startsWith('> ')) {
    const body = l.slice(2);
    const chunky = body.length > 240 || body.includes('\n');
    if (!chunky) return `<div class="line user">&gt; ${esc(body)}</div>`;
    const k = 'u' + body.length + '_' + body.slice(0, 24).replace(/[^a-zA-Z0-9]/g, '');
    const collapsed = collapsedMsgs.has(k);
    const shown = collapsed ? body.split('\n')[0].slice(0, 160) + ' …' : body;
    return `<div class="line user chunky"><button class="msgtoggle" data-k="${k}">${collapsed ? '+' : '−'}</button><span>&gt; ${esc(shown)}</span></div>`;
  }
  if (l.startsWith('[skylla]') || l.startsWith('---')) return `<div class="line sys">${esc(l)}</div>`;
  if (l.startsWith('⇠')) return `<div class="line res">${esc(l)}</div>`;
  const t = l.match(/^(\[[A-Za-z][^\]]*\])\s?([\s\S]*)$/); // "[ToolName] args"
  if (t) return `<div class="line tool"><span class="tname">${esc(t[1])}</span> ${esc(t[2])}</div>`;
  return `<div class="line">${md(esc(l)) || '&nbsp;'}</div>`;
}

export const panels = new Map(); // name -> { el, body }
const collapsedMsgs = new Set(); // keys of user messages the user has minimized

export let maximized = null;
let dragName = null;
let pendingDrop = null;

export function applyMax() {
  for (const [n, p] of panels) p.el.classList.toggle('max', n === maximized);
}
export function toggleMax(name) {
  maximized = maximized === name ? null : name;
  applyMax();
  if (lastState) render(lastState); // re-dock the composer into the maximized tile
}

export function panelFor(name, container, big) {
  let p = panels.get(name);
  if (p && p.el.parentElement !== container) { p.el.remove(); p = null; panels.delete(name); }
  if (!p) {
    const el = document.createElement('div');
    el.className = 'panel';
    el.innerHTML = `
      <div class="head" draggable="true">
        <span class="tag"></span>
        <span class="meta"></span>
        <span class="cost"></span>
        <span class="meta ctxpct"></span>
        <span class="meta burn"></span>
        <span class="status"></span>
        <span class="btns">
          <button class="pb pb-id" title="copy session id">id</button>
          <button class="pb pb-tx" title="full transcript">tx</button>
          <button class="pb pb-diff" title="branch diff / merge">Δ</button>
          <button class="pb pb-stop" title="interrupt current turn">■</button>
          <button class="pb pb-max" title="maximize (Esc to restore)">⛶</button>
          <button class="pb pb-kill" title="kill worker">✕</button>
        </span>
      </div>
      <div class="ctx"><div></div></div>
      <div class="permbar" hidden>
        <span class="ptext"></span>
        <button class="p-allow">Allow</button>
        <button class="p-deny">Deny</button>
      </div>
      <div class="askcard" hidden></div>
      <div class="pin" hidden title="your latest message · click to jump to it"></div>
      <div class="body"></div>`;
    container.appendChild(el);
    el.querySelector('.p-allow').addEventListener('click', () =>
      fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `@${name} /allow`, requestId: el.querySelector('.permbar').requestId }) }));
    el.querySelector('.p-deny').addEventListener('click', () =>
      fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `@${name} /deny`, requestId: el.querySelector('.permbar').requestId }) }));

    const head = el.querySelector('.head');
    // synthetic tiles (::shell) only get maximize; orch loses diff/kill
    if (name.startsWith('::'))
      for (const b of el.querySelectorAll('.pb-id,.pb-tx,.pb-diff,.pb-stop,.pb-kill')) b.remove();
    else if (name === 'orch')
      for (const b of el.querySelectorAll('.pb-diff,.pb-kill')) b.remove();
    el.querySelector('.pb-max').addEventListener('click', () => toggleMax(name));
    head.addEventListener('dblclick', e => { if (!e.target.closest('.pb')) toggleMax(name); });
    // cramped header (narrow tile): hovering it shows the full info line in a floating bar
    head.addEventListener('mouseenter', () => {
      if (el.clientWidth >= 560) return; // nothing is hidden at this width
      clearTimeout(tiTimer);
      tiTimer = setTimeout(() => showTileInfo(name, head), 150);
    });
    head.addEventListener('mouseleave', hideTileInfo);
    head.addEventListener('mousedown', hideTileInfo);
    head.addEventListener('dragstart', hideTileInfo);
    el.querySelector('.pb-id')?.addEventListener('click', () => {
      const id = targets().find(t => t.name === name)?.sessions?.at(-1);
      if (id) navigator.clipboard.writeText(id);
    });
    el.querySelector('.pb-tx')?.addEventListener('click', () => openTranscript(name));
    el.querySelector('.pb-diff')?.addEventListener('click', () => openDiff(name));
    el.querySelector('.pb-stop')?.addEventListener('click', () =>
      fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `@${name} /stop` }) }));
    el.querySelector('.pb-kill')?.addEventListener('click', () => {
      if (confirm(`Kill ${name}? Panel is removed; cost is kept.`))
        fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `@${name} /kill` }) });
    });

    // drag onto another panel's half to split that space (workers only)
    if (container === grid) {
      head.addEventListener('dragstart', () => { dragName = name; });
      head.addEventListener('dragend', () => { dragName = null; pendingDrop = null; dropHint().hidden = true; });
      el.addEventListener('dragover', e => {
        if (!dragName || dragName === name) return;
        e.preventDefault();
        const r = el.getBoundingClientRect();
        const rx = (e.clientX - r.left) / r.width, ry = (e.clientY - r.top) / r.height;
        const side = Math.min(rx, 1 - rx) < Math.min(ry, 1 - ry)
          ? (rx < .5 ? 'left' : 'right')
          : (ry < .5 ? 'top' : 'bottom');
        pendingDrop = { target: name, side };
        showDropHint(el, side);
      });
      el.addEventListener('dragleave', e => {
        if (!el.contains(e.relatedTarget)) dropHint().hidden = true;
      });
      el.addEventListener('drop', e => {
        if (!dragName || !pendingDrop || pendingDrop.target !== name) return;
        e.preventDefault();
        e.stopPropagation();
        applyDrop(dragName, pendingDrop);
        dragName = null; pendingDrop = null;
        dropHint().hidden = true;
      });
    }

    p = { el, body: el.querySelector('.body'), pin: el.querySelector('.pin') };
    p.body.addEventListener('scroll', () => {
      updatePin(p);
      // reaching the top of the broadcast tail pulls the session's deep buffer once
      if (!name.startsWith('::') && p.body.scrollTop < 40) loadDeepLines(p, name);
    });
    p.pin.addEventListener('click', () => p.pinTarget?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    // +/- toggle on chunky user messages
    p.body.addEventListener('click', e => {
      const b = e.target.closest('.msgtoggle');
      if (!b) return;
      collapsedMsgs.has(b.dataset.k) ? collapsedMsgs.delete(b.dataset.k) : collapsedMsgs.add(b.dataset.k);
      if (lastState) render(lastState);
    });
    panels.set(name, p);
  }
  return p;
}

// Deep scrollback: snapshots carry only a tail of each session's lines; the full
// server-side buffer is fetched once when the user scrolls a tile to the top.
function loadDeepLines(p, name) {
  if (p.deep || p.deepFetching) return;
  p.deepFetching = true;
  fetch(api('/lines?name=' + encodeURIComponent(name))).then(r => r.json()).then(j => {
    p.deepFetching = false;
    if (!j.ok) return;
    p.deep = j.lines;
    const keep = p.body.scrollHeight - p.body.scrollTop; // hold the viewport steady across the prepend
    if (lastState) render(lastState);
    p.body.scrollTop = p.body.scrollHeight - keep;
  }).catch(() => { p.deepFetching = false; });
}
// splice the fetched buffer onto the live tail: find where the tail starts inside it
function mergeDeep(deep, cur) {
  if (!deep?.length || !cur.length) return cur;
  for (let i = deep.length - 1; i >= 0; i--) {
    if (deep[i] === cur[0] && deep[i + 1] === cur[1] && deep[i + 2] === cur[2])
      return deep.slice(0, i).concat(cur);
  }
  return cur; // live tail has rolled past the fetched window; show the tail alone
}

// AskUserQuestion card: every question with its options as buttons, a free-text
// "other" box, Send and Skip. Built once per request id so selections survive re-renders.
// One single-select question: clicking an option answers straight away.
function renderAskCard(card, name, perm) {
  card.hidden = !perm;
  if (!perm) { card.innerHTML = ''; delete card.dataset.id; return; }
  if (card.dataset.id === perm.id) return;
  card.dataset.id = perm.id;
  const qs = perm.questions;
  const instant = qs.length === 1 && !qs[0].multiSelect;
  const post = text => fetch(api('/send'), { method: 'POST', body: JSON.stringify({ text: `@${name} ${text}`, requestId: perm.id }) });
  card.innerHTML = qs.map((q, qi) => `
    <div class="aq" data-q="${qi}">
      <div class="aq-text">${q.header ? `<span class="aq-head">${esc(q.header)}</span>` : ''}${esc(q.question)}${q.multiSelect ? ' <span class="aq-hint">(pick any)</span>' : ''}</div>
      <div class="aq-opts">${q.options.map((o, oi) =>
        `<button class="aq-opt" data-o="${oi}" title="${esc(o.description)}"><b>${esc(o.label)}</b>${o.description ? `<span>${esc(o.description)}</span>` : ''}</button>`).join('')}
        <input class="aq-other" placeholder="Other…" spellcheck="false">
      </div>
    </div>`).join('') + `
    <div class="aq-foot">
      ${perm.more > 0 ? `<span class="aq-hint">+${perm.more} more pending</span>` : ''}
      <button class="aq-skip" title="answer nothing: the model proceeds on its own judgment">Skip</button>
      ${instant ? '' : '<button class="aq-send">Send</button>'}
    </div>`;
  const collect = () => {
    const answers = Object.create(null);
    card.querySelectorAll('.aq').forEach(row => {
      const q = qs[+row.dataset.q];
      const picked = [...row.querySelectorAll('.aq-opt.on')].map(b => q.options[+b.dataset.o].label);
      const other = row.querySelector('.aq-other').value.trim();
      if (other) picked.push(other);
      if (picked.length) answers[q.id ?? q.question] = picked.join(', ');
    });
    return answers;
  };
  const send = () => {
    const answers = collect();
    if (!Object.keys(answers).length || qs.some(q => q.id && !answers[q.id])) return;
    card.classList.add('sent');
    post('/answer ' + JSON.stringify(answers));
  };
  card.querySelectorAll('.aq-opt').forEach(b => b.addEventListener('click', () => {
    const row = b.closest('.aq');
    const q = qs[+row.dataset.q];
    if (!q.multiSelect) row.querySelectorAll('.aq-opt').forEach(x => { if (x !== b) x.classList.remove('on'); });
    if (q.multiSelect) b.classList.toggle('on'); else b.classList.add('on');
    if (instant) send();
  }));
  card.querySelectorAll('.aq-other').forEach(inp => inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); send(); }
  }));
  card.querySelector('.aq-send')?.addEventListener('click', send);
  card.querySelector('.aq-skip').addEventListener('click', () => { card.classList.add('sent'); post('/deny'); });
}

export function renderWorker(p, w) {
  const { el, body } = p;
  const tag = el.querySelector('.tag');
  tag.textContent = w.name;
  tag.style.background = COLOR[w.color] ?? '#8b949e';
  const modeNote = w.wantMode && w.mode && w.wantMode !== w.mode ? ` · ${MODE_LABEL[w.mode] ?? w.mode} (no ${MODE_LABEL[w.wantMode] ?? w.wantMode})` : '';
  el.querySelector('.meta').textContent = `${w.label}${w.mult == null ? '' : ' ' + w.mult.toFixed(1) + 'x'} gen${w.generation}${modeNote}`;
  el.querySelector('.cost').textContent = w.spendLabel;
  el.querySelector('.ctxpct').textContent = `ctx ${w.contextPct == null ? 'unavailable' : w.contextPct + '%'}`;
  el.querySelector('.burn').textContent = w.burn > 0 ? `$${w.burn.toFixed(2)}/m` : '';
  el.querySelector('.burn').style.color = w.burn > 1 ? '#f87171' : '';
  const st = el.querySelector('.status');
  const stalled = w.stalled && w.status === 'running';
  st.textContent = stalled ? 'stalled' : w.status;
  st.className = `status ${stalled ? 'stalled' : w.status}`;
  const bar = el.querySelector('.ctx > div');
  bar.style.width = `${w.contextPct ?? 0}%`;
  bar.style.background = w.contextPct > 50 ? '#facc15' : '#4ade80';
  el.classList.toggle('dead', w.status === 'done' || w.status === 'killed' || w.status === 'error');

  const pb = el.querySelector('.permbar');
  pb.requestId = w.perm?.id ?? null;
  const asking = !!w.perm?.questions;
  pb.hidden = !w.perm || asking;
  if (w.perm && !asking) {
    const pt = el.querySelector('.ptext');
    pt.textContent = `[${w.perm.tool}] ${w.perm.detail}${w.perm.more > 0 ? `  (+${w.perm.more} more)` : ''}`;
    pt.title = pt.textContent; // the strip is one line: hover for the rest
  }
  renderAskCard(el.querySelector('.askcard'), w.name, asking ? w.perm : null);

  // don't clobber an in-progress text selection (copy/paste from panels)
  const sel = document.getSelection();
  if (sel && !sel.isCollapsed && body.contains(sel.anchorNode)) return;

  // first fill (fresh page or resumed run replaying history) always lands at the bottom
  const first = body.dataset.html === undefined;
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  // stateful line render: fenced ``` blocks get code styling
  let fence = false;
  const parts = [];
  for (const l of mergeDeep(p.deep, w.lines)) {
    if (/^\s*```/.test(l)) {
      // a line with a matched pair (```sql ...```) opens and closes on the spot: no toggle,
      // so one inline fence can't swallow the rest of the conversation as a code block
      if ((l.match(/```/g) ?? []).length % 2 === 1) fence = !fence;
      parts.push(`<div class="line fenceline">${esc(l)}</div>`);
      continue;
    }
    if (fence && l.startsWith('> ')) fence = false; // user prompts are outside any fence: a stray ``` left it open
    parts.push(fence ? `<div class="line codeblock">${esc(l) || '&nbsp;'}</div>` : lineHtml(l));
  }
  const html = parts.join('')
    + (w.status === 'running' ? '<div class="thinking"><i></i><i></i><i></i></div>' : '');
  if (body.dataset.html !== html) {
    body.innerHTML = html;
    body.dataset.html = html;
    if (first || nearBottom) body.scrollTop = body.scrollHeight;
  }
  updatePin(p);
}

// Show the latest user message pinned at the top once it has scrolled out of view.
function updatePin(p) {
  if (!p.pin) return;
  const users = p.body.querySelectorAll('.line.user');
  const last = users[users.length - 1];
  const top = p.body.getBoundingClientRect().top;
  const show = !!last && last.getBoundingClientRect().top < top;
  p.pinTarget = last;
  if (show) {
    const text = (last.querySelector('span') ?? last).textContent;
    if (p.pin.textContent !== text) p.pin.textContent = text;
    p.pin.style.top = p.body.offsetTop + 'px';
  }
  p.pin.hidden = !show;
}

// --- hover info bar: the full header line for tiles too narrow to show it ---
const tileinfo = document.createElement('div');
tileinfo.id = 'tileinfo';
tileinfo.hidden = true;
document.body.appendChild(tileinfo);
let tiTimer = null;

function tileInfoText(name) {
  if (name === '::shell') return 'shell · shared console of every session';
  if (name === '::git') return 'git · read-only history of this repo';
  const w = [lastState?.orchestrator, ...(lastState?.workers ?? [])].find(x => x?.name === name);
  if (!w) return name;
  return [
    w.name,
    `${w.label}${w.mult == null ? '' : ' ' + w.mult.toFixed(1) + 'x'} gen${w.generation}`,
    w.spendLabel,
    `ctx ${w.contextPct == null ? 'unavailable' : w.contextPct + '%'}`,
    w.burn > 0 ? `$${w.burn.toFixed(2)}/min` : null,
    w.stalled && w.status === 'running' ? 'stalled' : w.status,
    (w.sessions ?? []).at(-1)?.slice(0, 8),
  ].filter(Boolean).join(' · ');
}

function showTileInfo(name, head) {
  tileinfo.textContent = tileInfoText(name);
  tileinfo.hidden = false;
  const r = head.getBoundingClientRect();
  tileinfo.style.top = r.bottom + 4 + 'px';
  tileinfo.style.left = '0px'; // park it, measure, then clamp into the viewport
  tileinfo.style.left = Math.max(8, Math.min(r.left, window.innerWidth - tileinfo.offsetWidth - 8)) + 'px';
}
function hideTileInfo() { clearTimeout(tiTimer); tileinfo.hidden = true; }

// remove the panels of sessions that no longer exist
export function prunePanels(alive) {
  for (const [name, p] of panels) {
    if (!alive.has(name)) { p.el.remove(); panels.delete(name); if (maximized === name) maximized = null; }
  }
}
