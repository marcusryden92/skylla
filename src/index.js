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
import { resumeRun } from './app/launch.js';
import { handleUserInput } from './app/commands.js';
import { claimCodexRun } from './providers/openai/owner.js';

const cli = parseArgs(process.argv.slice(2), process.cwd());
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
} else {
  runId = newRunId();
}
const runDir = join(runsDir, runId);
initContext(cli, { runId, runDir, budget, startIdle, entry: fileURLToPath(import.meta.url), provider: manifest?.provider });
if (manifest?.provider === 'openai') {
  try {
    ctx.codexLease = await claimCodexRun(runDir);
    manifest = readManifest(runDir, { resume: true });
    if (!cli.budgetFromArgs) {
      state.budget = parseBudget(manifest.budget) ?? cli.budget;
      state.perWorkerBudget = state.budget / 2;
    }
  } catch (e) {
    console.error('skylla: cannot resume ' + runId + ': ' + e.message);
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
} else {
  const { startDashboard } = await import('./app/dashboard.js');
  await startDashboard();
}
setInterval(rerender, 1000).unref();
if (manifest) resumeRun(manifest);
else if (!startIdle) startOrchestrator();
startMonitors();
// else: start screen - the UI calls startFromLauncher()
