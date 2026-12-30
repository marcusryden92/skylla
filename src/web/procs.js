// Processes dialog: every skylla window, session host and claude process on
// this machine, with kill buttons for the lingering ones. Data comes from
// GET /procs (local clients only); kills go through POST /prockill (taskkill /t).
import { esc, ago } from './util.js';
import { api } from './api.js';

export const procsModal = document.getElementById('procsmodal');
const listEl = document.getElementById('procs-list');
const noteEl = document.getElementById('procs-note');
const killStaleBtn = document.getElementById('procs-killstale');

const mb = n => (n > 0 ? Math.round(n / 1048576) + 'MB' : '');
const baseOf = p => String(p ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p ?? '');

let stalePids = []; // pids the "Kill all stale" button sweeps

async function killPid(pid) {
  try {
    const r = await (await fetch(api('/prockill'), { method: 'POST', body: JSON.stringify({ pid }) })).json();
    if (!r.ok) alert('kill failed: ' + (r.text ?? 'unknown error'));
  } catch { alert('kill failed: could not reach skylla'); }
}

function rowHtml({ cls = '', tag, tagColor = '#8b949e', main, detail, status, statusCls = 'st-dim', pid, mem, started, kill }) {
  return '<div class="proc-row ' + cls + '">'
    + (tag ? '<span class="tag" style="background:' + tagColor + '">' + esc(tag) + '</span>' : '')
    + '<b>' + esc(main) + '</b>'
    + '<span class="grow" title="' + esc(detail ?? '') + '">' + esc(detail ?? '') + '</span>'
    + (status ? '<span class="' + statusCls + '">' + esc(status) + '</span>' : '')
    + '<span class="st-dim">pid ' + pid + (mem ? ' · ' + mem : '') + (started ? ' · ' + esc(ago(started)) : '') + '</span>'
    + (kill ? '<button class="proc-kill" data-pid="' + pid + '" data-desc="' + esc(kill) + '">Kill</button>' : '')
    + '</div>';
}

function renderReport(r) {
  stalePids = [];
  const parts = [];

  parts.push('<div class="proc-sec">Skylla windows</div>');
  for (const w of r.windows ?? []) {
    parts.push(rowHtml({
      tag: 'window', tagColor: w.self ? '#4ade80' : '#8b949e',
      main: ':' + w.port + (w.self ? ' (this one)' : ''),
      detail: baseOf(w.cwd) + (w.runId ? ' · run ' + w.runId : '') + ' · ' + w.cwd,
      pid: w.pid, mem: mb(w.mem), started: w.startedAt,
      kill: w.self ? null : 'skylla window :' + w.port + ' (its sessions keep running in their hosts)',
    }));
  }
  if (!(r.windows ?? []).length) parts.push('<div class="dim">none registered</div>');

  parts.push('<div class="proc-sec">Session hosts (one per claude session; they outlive restarts)</div>');
  for (const h of r.hosts ?? []) {
    const stale = !h.owner;
    if (stale) stalePids.push(h.pid);
    parts.push(rowHtml({
      cls: stale ? 'stale' : '',
      tag: h.name, tagColor: stale ? '#f87171' : '#58a6ff',
      main: baseOf(h.project) + (h.runId ? ' · run ' + h.runId : ''),
      detail: 'claude pid ' + (h.claudePid ?? '?') + (h.claudeAlive === false ? ' (exited)' : '') + ' · ' + h.project,
      status: stale ? 'STALE' : h.attached ? 'attached' : h.owner,
      statusCls: stale ? 'st-stale' : h.attached ? 'st-ok' : 'st-dim',
      pid: h.pid, mem: mb(h.mem), started: h.started,
      kill: h.attached
        ? null // live tile: use its ✕ so skylla retires it cleanly
        : 'host "' + h.name + '" and its claude (the conversation stays on disk and can be resumed)',
    }));
  }
  if (!(r.hosts ?? []).length) parts.push('<div class="dim">no session hosts running</div>');

  if ((r.orphans ?? []).length) {
    parts.push('<div class="proc-sec">Orphan claude sessions (skylla-launched, no host or window found)</div>');
    for (const o of r.orphans) {
      stalePids.push(o.pid);
      parts.push(rowHtml({
        cls: 'stale', tag: 'claude', tagColor: '#f87171',
        main: 'claude', detail: o.cmd, status: 'STALE', statusCls: 'st-stale',
        pid: o.pid, mem: mb(o.mem), started: o.started,
        kill: 'orphan claude session',
      }));
    }
  }

  if ((r.extras ?? []).length) {
    parts.push('<div class="proc-sec">Other</div>');
    for (const x of r.extras) {
      const mine = x.port && String(x.port) === location.port;
      parts.push(rowHtml({
        tag: 'proc',
        main: x.kind + (x.port ? ' :' + x.port : '') + (mine ? ' (this one)' : ''),
        detail: x.cmd ?? '',
        status: x.stale ? 'backend gone' : null, statusCls: 'st-stale',
        pid: x.pid, mem: mb(x.mem), started: x.started,
        kill: mine || x.attached ? null : x.kind,
      }));
      if (x.stale) stalePids.push(x.pid);
    }
  }

  listEl.innerHTML = parts.join('');
  noteEl.textContent = r.scan === 'ok' ? '' : 'process scan unavailable — showing registered windows and hosts only';
  killStaleBtn.hidden = !stalePids.length;
  killStaleBtn.textContent = 'Kill all stale (' + stalePids.length + ')';

  for (const b of listEl.querySelectorAll('.proc-kill')) {
    b.addEventListener('click', async () => {
      if (!confirm('Force kill pid ' + b.dataset.pid + ' — ' + b.dataset.desc + '?')) return;
      b.disabled = true;
      await killPid(+b.dataset.pid);
      setTimeout(load, 700);
    });
  }
}

async function load() {
  listEl.innerHTML = '<div class="dim">scanning processes…</div>';
  noteEl.textContent = '';
  killStaleBtn.hidden = true;
  let r = null;
  try {
    const res = await fetch(api('/procs'));
    r = res.status === 403 ? { forbidden: true } : await res.json();
  } catch { /* unreachable */ }
  if (r?.forbidden) { listEl.innerHTML = '<div class="dim">only available from this machine (remote clients cannot manage processes)</div>'; return; }
  if (!r?.ok) { listEl.innerHTML = '<div class="dim">' + esc(r?.text ?? 'could not scan processes') + '</div>'; return; }
  renderReport(r);
}

document.getElementById('procs-btn').addEventListener('click', () => { procsModal.hidden = false; load(); });
document.getElementById('procs-refresh').addEventListener('click', load);
document.getElementById('procs-close').addEventListener('click', () => { procsModal.hidden = true; });
procsModal.addEventListener('click', e => { if (e.target === procsModal) procsModal.hidden = true; });
killStaleBtn.addEventListener('click', async () => {
  if (!confirm('Force kill ' + stalePids.length + ' stale process(es)? Their conversations stay on disk and can be resumed.')) return;
  killStaleBtn.disabled = true;
  for (const pid of stalePids) await killPid(pid);
  killStaleBtn.disabled = false;
  load();
});
