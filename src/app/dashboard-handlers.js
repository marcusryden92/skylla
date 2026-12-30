// What the dashboard's HTTP endpoints do: the on* callbacks handed to server.js.
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { isTrusted, trustDir, normDir } from '../trust.js';
import { listRuns } from '../runs.js';
import { listInstances } from '../util/instances.js';
import { scanProcesses, buildProcReport, killTree } from '../util/procs.js';
import { branchDiff, mergeBranch, discardBranch, gitGraph } from '../util/git.js';
import { state, ctx, layoutFile, saveManifest, sessionByName, sysToOrch } from './context.js';
import { handleUserInput } from './commands.js';
import { closeCodexRun, continueWithProvider, findSavedRun, providerContinuation, startFromLauncher, validateWindowLaunch } from './launch.js';
import { getProvider } from '../providers/index.js';
import { providerAuth } from './provider-auth.js';

// another skylla process, detached from this one (new window, /restart replacement)
export function spawnSelf(args, opts = {}) {
  spawn(process.execPath, [ctx.entry, ...args], { detached: true, stdio: 'ignore', ...opts }).unref();
}

// pids the Procs dialog may kill: only ever what the latest scan reported
let killablePids = new Map();
const processIdentity = row => row?.Started ? JSON.stringify([row.Started, row.Name, row.ParentProcessId, row.CommandLine]) : null;

export const handlers = {
  onInput: handleUserInput,
  onStart: opts => startFromLauncher(opts),
  onProviderAuth: providerAuth,
  onProviderContinuation: providerContinuation,
  onContinueWithProvider: continueWithProvider,
  onCatalog: async ({ provider, dir }) => {
    const adapter = getProvider(provider);
    const cwd = normDir(dir || state.cwd);
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Choose an existing folder.');
    const paused = provider === 'openai' && process.env.SKYLLA_DISABLE_OPENAI === '1';
    if (paused) throw new Error('New Codex runs are paused by SKYLLA_DISABLE_OPENAI.');
    const available = adapter.available();
    const models = adapter.discover && available ? await adapter.discover(cwd)
      : Object.keys(adapter.models ?? {}).map(id => ({ id, label: id, efforts: adapter.efforts }));
    return {
      ok: true, provider, label: adapter.label, available, modes: adapter.modes,
      models: models.map(({ id, label, efforts, isDefault }) => ({
        id, label, efforts, isDefault: !!isDefault, priced: !adapter.modelBudgetError?.(id, 1),
      })),
    };
  },
  onInstances: listInstances,
  // Procs dialog: census of related processes (windows, hosts, claudes)
  onProcs: cb => scanProcesses(procs => {
    const sessions = [state.orchestrator, ...state.workers].filter(Boolean);
    const { report, killable } = buildProcReport({
      procs,
      scanOk: !!procs,
      instances: listInstances(),
      self: { pid: process.pid, runId: ctx.runId, cwd: state.cwd },
      attachedHostPids: new Set(sessions.map(w => w.hostPid).filter(Boolean)),
      attachedNames: new Set(sessions.filter(w => w.active).map(w => w.name)),
      directPids: new Set(sessions.map(w => (w.direct && w.pid) || null).filter(Boolean)),
      codexChildren: sessions.filter(w => w.provider === 'openai' && w.pid).map(w => ({ pid: w.pid, name: w.name })),
    });
    killablePids = new Map((procs ?? []).filter(row => killable.has(row.ProcessId) && processIdentity(row))
      .map(row => [row.ProcessId, processIdentity(row)]));
    cb(report);
  }),
  onProcKill: (pid, cb) => {
    const identity = killablePids.get(pid);
    if (!identity || pid === process.pid)
      return cb({ ok: false, text: `pid ${pid} is not in the last scan - refresh and retry` });
    scanProcesses(procs => {
      if (processIdentity(procs?.find(row => row.ProcessId === pid)) !== identity ||
          [state.orchestrator, ...state.workers].some(w => w?.pid === pid || w?.hostPid === pid))
        return cb({ ok: false, text: 'Process ownership changed. Refresh and retry.' });
      killTree(pid, cb);
    });
  },
  // folder tab ✕: sessions stay in their hosts; the 'exit' handler drops the registry file
  onQuit: async ({ electron = false } = {}) => {
    if (electron && state.provider !== 'openai') return { ok: true };
    if (state.provider === 'openai') {
      if (ctx.switchingRun) return { ok: false, text: 'A run switch is in progress.' };
      ctx.switchingRun = true;
      try { await closeCodexRun({ cancel: true }); }
      catch (e) { ctx.switchingRun = false; return { ok: false, text: e.message }; }
    } else saveManifest(); // no-op on the start screen
    setTimeout(() => process.exit(0), 150); // let the HTTP response flush first
    return { ok: true };
  },
  // "open folder": new window = fresh skylla instance; current = repoint this one
  onOpenFolder: async ({ dir, model, mode, runId, provider, effort, permMode, budget }) => {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Choose an existing folder.');
    if (mode === 'current') return startFromLauncher({ dir, model, provider, effort, mode: permMode, budget });
    const args = ['-C', dir];
    const saved = mode === 'resume' ? findSavedRun(dir, runId) : null;
    if (saved && provider && provider !== saved.manifest.provider) throw new Error('Resume uses the saved provider.');
    const selected = saved?.manifest.provider ?? provider ?? state.provider;
    await validateWindowLaunch({ dir, provider: selected, model, effort, mode: permMode, budget, saved });
    args.push('--provider', selected);
    if (saved) args.push('resume', saved.id);
    else {
      if (permMode) args.push('--mode', permMode);
      if (model) args.push('--orch-model', model);
      if (effort) args.push('--effort', effort);
      if (budget != null) args.push('--budget', Number.isFinite(budget) ? String(budget) : 'unlimited');
    }
    spawnSelf(args);
    return { ok: true };
  },
  onRemote: () => ctx.requestRemote(),
  onLines: name => {
    const w = sessionByName(name);
    return w ? { ok: true, lines: w.lines } : { ok: false, lines: [] };
  },
  // read-only history for the ::git tile
  onGitTree: cb => gitGraph(state.cwd, cb),
  onTrust: dir => ({ trusted: trustDir(dir || state.cwd) }),
  isTrusted: dir => isTrusted(dir || state.cwd),
  onListRuns: dir => listRuns(join(resolve(dir || state.cwd), '.skylla', 'runs')),
  // --- diff review: worktree workers only ---
  onDiff: name => {
    const w = state.workers.find(x => x.name === name);
    if (!w || w.cwd === state.cwd) return { ok: false, text: 'no worktree branch for this worker (spawned without "worktree":true)' };
    return branchDiff(state.cwd, name);
  },
  onMerge: name => {
    const r = mergeBranch(state.cwd, name);
    sysToOrch(r.ok
      ? `User merged skylla/${name} into the main working tree via the dashboard.`
      : `User tried to merge skylla/${name} but it CONFLICTED and was aborted. Resolve it or assign a worker to.`);
    return r;
  },
  onDiscard: name => {
    const r = discardBranch(state.cwd, name);
    if (r.ok) sysToOrch(`User discarded branch skylla/${name} via the dashboard.`);
    return r;
  },
  // --- full transcript from the session jsonl on disk ---
  onTranscript: name => {
    const w = sessionByName(name);
    if (!w) return { ok: false, text: 'unknown session' };
    const text = w.provider === 'openai'
      ? w.adapter.readRecovery(state.runDir, w) : w.adapter.readTranscript?.(w.cwd, w.sessionIds) ?? null;
    return text === null ? { ok: false, text: 'transcript file not found' }
      : { ok: true, text, format: w.provider === 'openai' ? 'text' : 'jsonl' };
  },
  onLayout: tree => {
    state.layout = tree;
    try { writeFileSync(layoutFile(), JSON.stringify(tree)); } catch { /* disk hiccup, layout stays in memory */ }
  },
  onUpload: (target, name, buf) => {
    if (ctx.switchingRun) return false;
    const dir = join(state.runDir, 'uploads');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${Date.now()}-${name}`);
    writeFileSync(file, buf);
    const t = [state.orchestrator, ...state.workers].find(w => w?.name === target) ?? state.orchestrator;
    t?.send(`The user uploaded a file for you: "${file}". Read it and use it as context for the current task.`);
  },
};
