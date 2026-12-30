#!/usr/bin/env node
// Entry point: parse the command line, pick the run, start a UI, start the sessions.
// The moving parts live in app/ (stateful, share app/context.js) and util/ (pure helpers).
import { readManifest } from './manifest.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listRuns, newRunId } from './runs.js';
import { parseArgs } from './util/args.js';
import { parseBudget } from './util/budget.js';
import { state, ctx, initContext, prepareRunDir, rerender } from './app/context.js';
import { startMonitors } from './app/monitors.js';
import { startOrchestrator } from './app/orch.js';
import { closeCodexRun, resumeRun, savedCodexMode, stopSessions, validateCodexLaunch } from './app/launch.js';
import { handleUserInput } from './app/commands.js';
import { claimCodexRun } from './providers/openai/owner.js';

let cli;
try { cli = parseArgs(process.argv.slice(2), process.cwd()); }
catch (e) { console.error('skylla: ' + e.message); process.exit(1); }
const runsDir = join(cli.cwd, '.skylla', 'runs');

// `skylla runs`: list resumable runs (one line per run; workers are restored implicitly)
if (cli.task === 'runs') {
  const list = listRuns(runsDir);
  if (!list.length) { console.log(`no runs in ${runsDir}`); process.exit(0); }
  list.forEach((r, i) => {
    const model = r.provider === 'claude' ? String(r.orch).replace('claude-', '').replace(/-[0-9].*$/, '') : r.orch;
    console.log(`${r.id}  ${r.spendLabel}  ${r.provider ?? 'unknown'}  orch:${model}  replies:${r.replies}  ${r.title.slice(0, 70)}${i === 0 ? '  <- most recent (default for resume)' : ''}`);
  });
  process.exit(0);
}

// --- which run: resume a saved one, start a new one, or idle on the start screen ---
let runId, manifest = null, { budget } = cli;
// no task and no "resume": show the start screen instead of spending on a fresh orchestrator
// (the terminal UI has no start screen, so --tui keeps the old behaviour)
const startIdle = !cli.resumeMode && !cli.task && !cli.useTui;
if (cli.resumeMode) {
  runId = cli.resumeRunId ?? listRuns(runsDir)[0]?.id; // most recently active, not newest
  if (!runId || !existsSync(join(runsDir, runId, 'manifest.json'))) {
    console.error(cli.resumeRunId ? `skylla: run "${cli.resumeRunId}" not found in ${runsDir}` : `skylla: no runs to resume in ${runsDir}`);
    process.exit(1);
  }
  try { manifest = readManifest(join(runsDir, runId), { resume: true }); }
  catch (e) { console.error('skylla: cannot resume ' + runId + ': ' + e.message); process.exit(1); }
  if (!cli.budgetFromArgs) budget = parseBudget(manifest.budget) ?? budget;
  if (cli.provider && cli.provider !== manifest.provider) {
    console.error(`skylla: run ${runId} belongs to ${manifest.provider}. Resume with its saved provider.`);
    process.exit(1);
  }
} else {
  runId = newRunId();
}
const runDir = join(runsDir, runId);
const provider = manifest?.provider ?? cli.provider ?? 'claude';
initContext(cli, { runId, runDir, budget, startIdle, entry: fileURLToPath(import.meta.url), provider });
if (!startIdle && provider === 'openai') {
  try {
    if (manifest) {
      ctx.codexLease = await claimCodexRun(runDir);
      manifest = readManifest(runDir, { resume: true });
      if (!cli.budgetFromArgs) {
        state.budget = parseBudget(manifest.budget) ?? cli.budget;
        state.perWorkerBudget = state.budget / 2;
      }
    } else if (existsSync(runDir)) {
      throw new Error('A run already uses this ID. Retry to start a new run.');
    }
    const mode = cli.permModeFromArgs ? cli.permMode : savedCodexMode(manifest);
    const launch = await validateCodexLaunch({
      cwd: cli.cwd, model: manifest?.orchestrator.model ?? cli.orchModel,
      effort: manifest?.orchestrator.effort ?? cli.effort, budget: state.budget, mode, recovery: !!manifest,
    });
    ctx.providerModels = launch.models;
    ctx.orchModel = launch.model;
    ctx.codexLease ??= await claimCodexRun(runDir);
  } catch (e) {
    console.error('skylla: cannot open Codex run: ' + e.message);
    process.exit(1);
  }
}
if (!startIdle) prepareRunDir();

// --- UI: Electron window (default) or terminal via --tui ---
if (cli.useTui) {
  const React = (await import('react')).default;
  const { render } = await import('ink');
  const { App } = await import('./ui.js');
  const view = () => React.createElement(App, { state, onSubmit: handleUserInput });
  const app = render(view());
  ctx.rerender = () => app.rerender(view());
  app.waitUntilExit().then(async () => {
    ctx.rerender = () => {};
    if (provider === 'openai') await closeCodexRun({ cancel: true });
    else if (cli.directMode) await stopSessions([state.orchestrator, ...state.workers]);
    process.exit(0);
  }).catch(e => {
    console.error('skylla: ' + e.message);
    process.exit(1);
  });
} else {
  const { startDashboard } = await import('./app/dashboard.js');
  await startDashboard();
}
setInterval(rerender, 1000).unref();
if (manifest) resumeRun(manifest);
else if (!startIdle) startOrchestrator(cli.effort);
startMonitors();
// else: start screen - the UI calls startFromLauncher()
