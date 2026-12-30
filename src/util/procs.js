// Related-process census for the dashboard's Procs dialog: every skylla
// window, session host and claude on this machine, read from the OS process
// table; host meta files fill in names and claude pids. The scan is
// Windows-only (PowerShell CIM) - elsewhere it reports scan 'failed' and the
// dialog still shows the registered windows.
import { spawn } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { readJson, pidAlive } from './sys.js';

const PS_SCRIPT = `Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='claude.exe' OR Name='codex.exe' OR Name='electron.exe' OR Name='cloudflared.exe'" | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,@{N='Started';E={([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}} | ConvertTo-Json -Compress`;

// cb(rows) with the raw CIM rows, or cb(null) when the scan isn't possible.
export function scanProcesses(cb) {
  if (process.platform !== 'win32') return cb(null);
  let done = false;
  const finish = v => { if (!done) { done = true; cb(v); } };
  let ps;
  try {
    // -EncodedCommand dodges every cmd/PowerShell quoting rule
    ps = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')],
      { windowsHide: true });
  } catch { return finish(null); }
  let out = '';
  ps.stdout.on('data', d => { out += d; });
  ps.on('error', () => finish(null));
  ps.on('close', () => {
    let j = null;
    try { j = JSON.parse(out); } catch { /* empty or garbled */ }
    finish(j == null ? [] : Array.isArray(j) ? j : [j]);
  });
  setTimeout(() => { try { ps.kill(); } catch { /* already gone */ } finish(null); }, 10_000).unref?.();
}

const norm = p => String(p ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

// Turn a raw scan + the instance registry into what the dialog shows, plus the
// set of pids the kill endpoint may act on (only ever pids from this report).
export function buildProcReport({ procs, scanOk, instances, self, attachedHostPids, attachedNames, directPids, codexChildren = [] }) {
  const rows = (procs ?? []).map(p => ({
    pid: p.ProcessId, ppid: p.ParentProcessId, name: String(p.Name ?? '').toLowerCase(),
    cmd: String(p.CommandLine ?? ''), mem: p.WorkingSetSize ?? 0, started: p.Started ?? null,
  })).filter(p => p.pid);
  const byPid = new Map(rows.map(r => [r.pid, r]));
  const killable = new Set();

  // skylla windows: the live-instance registry, memory filled in from the scan
  const windows = instances.map(i => ({
    pid: i.pid, port: i.port, cwd: i.cwd, runId: i.runId ?? null,
    startedAt: i.startedAt, self: i.pid === self.pid, mem: byPid.get(i.pid)?.mem ?? 0,
  }));
  const instPids = new Set(instances.map(i => i.pid));
  for (const w of windows) if (!w.self) killable.add(w.pid);

  // session hosts: node processes running host.js; the cfg path in their
  // command line carries the session name, run id and project folder
  const hosts = [];
  const hostByPid = new Map();
  const hostByClaudePid = new Map();
  for (const r of rows) {
    if (r.name !== 'node.exe' || !/[\\/]host\.js/i.test(r.cmd)) continue;
    const cfg = r.cmd.match(/host\.js"?\s+"?(.+?\.json)"?\s*$/i)?.[1] ?? null;
    const meta = cfg ? readJson(cfg.replace(/\.json$/i, '.meta.json')) : null;
    const hostsDir = cfg ? dirname(cfg) : null;
    const runDir = hostsDir ? dirname(hostsDir) : null;
    const inRuns = cfg ? /[\\/]\.skylla[\\/]runs[\\/]/i.test(cfg) : false;
    const runId = inRuns ? basename(runDir) : null;
    const project = inRuns ? dirname(dirname(dirname(runDir))) : (hostsDir ?? '?');
    let owner = null;
    if (runId && runId === self.runId && norm(project) === norm(self.cwd)) owner = 'this window';
    else {
      const inst = instances.find(i => i.pid !== self.pid && norm(i.cwd) === norm(project) && (!i.runId || i.runId === runId));
      if (inst) owner = ':' + inst.port;
    }
    const name = cfg ? basename(cfg, '.json') : '?';
    const row = {
      pid: r.pid, mem: r.mem, started: meta?.startedAt ?? r.started,
      name, project, runId,
      claudePid: meta?.claudePid ?? null,
      claudeAlive: meta?.claudePid ? pidAlive(meta.claudePid) : null,
      owner,
      attached: attachedHostPids.has(r.pid) || (owner === 'this window' && attachedNames.has(name)),
    };
    hosts.push(row);
    hostByPid.set(r.pid, row);
    if (row.claudePid) hostByClaudePid.set(row.claudePid, row);
    if (!row.attached) killable.add(r.pid);
  }

  // claude sessions: fold the ones a host owns into its row; skylla-shaped
  // strays (stream-json) become orphans. Interactive claude in a terminal has
  // no stream-json flag and is never listed - it isn't ours to kill.
  const orphans = [];
  for (const r of rows) {
    const isClaude = r.name === 'claude.exe'
      || (r.name === 'node.exe' && /claude|cli\.js/i.test(r.cmd) && !/[\\/]host\.js/i.test(r.cmd));
    if (!isClaude || instPids.has(r.pid) || hostByPid.has(r.pid)) continue;
    const host = hostByClaudePid.get(r.pid) ?? hostByPid.get(r.ppid) ?? hostByClaudePid.get(r.ppid);
    if (host) {
      host.claudeAlive = true;
      host.mem += r.mem;
      if (!host.attached) killable.add(r.pid);
      continue;
    }
    if (directPids.has(r.pid) || instPids.has(r.ppid)) continue; // direct-mode child of a live window
    if (!/stream-json/i.test(r.cmd)) continue;
    orphans.push({ pid: r.pid, mem: r.mem, started: r.started, cmd: r.cmd.slice(0, 220) });
    killable.add(r.pid);
  }

  // dashboard (electron) windows, tunnels, unregistered backends
  const extras = codexChildren.map(({ pid, name }) => {
    const r = byPid.get(pid);
    return { pid, kind: `Codex · ${name} (this run)`, mem: r?.mem ?? 0, started: r?.started ?? null, attached: true };
  });
  for (const r of rows) {
    if (r.name === 'codex.exe' || /[\\/]codex(?:\.js)?["\s]/i.test(r.cmd)) continue;
    let x = null;
    if (r.name === 'electron.exe' && /electron-main\.cjs/i.test(r.cmd) && !/--type=/.test(r.cmd)) {
      const port = r.cmd.match(/127\.0\.0\.1:(\d+)/)?.[1] ?? null;
      const live = port && instances.some(i => String(i.port) === port);
      x = { pid: r.pid, kind: 'dashboard window', port, stale: !!port && !live };
    } else if (r.name === 'cloudflared.exe') {
      x = { pid: r.pid, kind: 'tunnel (cloudflared)' };
    } else if (r.name === 'node.exe' && !hostByPid.has(r.pid) && !instPids.has(r.pid)
      && /skylla[\\/]src[\\/]index\.js/i.test(r.cmd)) {
      x = { pid: r.pid, kind: 'skylla backend (unregistered)', stale: true };
    }
    if (!x) continue;
    extras.push({ mem: r.mem, started: r.started, ...x });
    killable.add(r.pid);
  }

  killable.delete(self.pid);
  return { report: { ok: true, scan: scanOk ? 'ok' : 'failed', windows, hosts, orphans, extras }, killable };
}

// Force-kill a process and everything under it (hosts own their claude, claude
// owns its shells). cb({ok}) or ({ok:false,text}).
export function killTree(pid, cb) {
  let done = false;
  const finish = v => { if (!done) { done = true; cb(v); } };
  if (process.platform !== 'win32') {
    try { process.kill(pid); finish({ ok: true }); } catch (e) { finish({ ok: false, text: e.message }); }
    return;
  }
  const p = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true });
  let err = '';
  p.stderr.on('data', d => { err += d; });
  p.on('error', e => finish({ ok: false, text: e.message }));
  p.on('close', code => finish(code === 0 ? { ok: true } : { ok: false, text: err.trim() || `taskkill exit ${code}` }));
}
