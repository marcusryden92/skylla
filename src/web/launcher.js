// Start-screen state: folder, model / effort / mode / budget for a new run, and the resume list.
// Lives above the Launcher card because the input box (first task) and the model
// switcher in its corner start runs and change these settings too.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getJson, postJson, prefGet, prefSet } from './api.js';
import { parseBudget } from './util.js';

// Workspace trust: claude ignores a folder's .claude settings (permission rules)
// until it is trusted, and headless workers never show the trust dialog.
export async function ensureTrust(dir) {
  try {
    const { trusted } = await getJson(`/trust?dir=${encodeURIComponent(dir)}`);
    if (trusted) return true;
    if (!confirm(`Trust this folder?

${dir}

Claude will apply its .claude settings (permission rules, hooks, MCP servers). Only trust code you know.`)) return false;
    const r = await postJson('/trust', { dir });
    if (!r.trusted) alert('Could not record trust in ~/.claude.json.');
    return r.trusted;
  } catch { return false; }
}

// '' -> null (no cap chosen), a number or 'unlimited', or undefined when it is neither
export const budgetOf = text => text.trim() === '' ? null : parseBudget(text) ?? undefined;

export function useLauncher(s) {
  const shown = !!s?.launcher;
  const [model, setModelState] = useState(() => prefGet('skylla.launcherModel') || 'sonnet');
  const [effort, setEffortState] = useState(() => prefGet('skylla.launcherEffort') || null);
  const [dir, setDir] = useState(null);
  const [budget, setBudgetState] = useState('');
  const [budgetTouched, setBudgetTouched] = useState(false);
  const [mode, setModeState] = useState(null);
  const [modeTouched, setModeTouched] = useState(false); // untouched -> /start sends no mode and a resume keeps its saved one
  const [runs, setRuns] = useState(null); // null while loading
  const runsRef = useRef(null); // the resume list's element, so "/resume" in the input can scroll to it

  // each time the start screen comes up: this folder, and the budget remembered across
  // launches (unless --budget was given). Before paint, so the card never shows blank.
  useLayoutEffect(() => {
    if (!shown) { setDir(null); return; }
    setDir(d => d ?? s.cwd);
    const cur = s.budget == null ? 'unlimited' : String(s.budget);
    setBudgetState(s.budgetFromArgs ? cur : (prefGet('skylla.launcherBudget') || cur));
    setBudgetTouched(false);
    setModeState(s.permMode ?? 'acceptEdits');
    setModeTouched(false);
  }, [shown]);

  useEffect(() => {
    if (!shown || !dir) return;
    let stale = false;
    setRuns(null);
    getJson('/runs?dir=' + encodeURIComponent(dir))
      .catch(() => []) // offline
      .then(list => { if (!stale) setRuns(list); });
    return () => { stale = true; };
  }, [shown, dir]);

  async function launch(opts) {
    try {
      const b = budgetOf(budget);
      if (b === undefined) return alert('Budget must be a number of 0 or more, or "unlimited".');
      // new run: always send the cap; resume: only when the user changed it (else the run keeps its own)
      const cap = opts.action === 'resume' && !budgetTouched ? null : b;
      const r = await postJson('/start', { dir, model, effort, mode: modeTouched ? mode : null, budget: cap, ...opts });
      if (!r.ok) alert(r.text ?? 'could not start');
    } catch { alert('could not reach skylla'); }
  }

  return {
    dir, model, effort, mode, budget, runs, runsRef, launch,
    setModel: m => { setModelState(m); prefSet('skylla.launcherModel', m); },
    setEffort: v => { setEffortState(v); prefSet('skylla.launcherEffort', v || null); },
    setMode: v => { setModeState(v); setModeTouched(true); },
    setBudget: v => { setBudgetState(v); setBudgetTouched(true); prefSet('skylla.launcherBudget', v); },
    pickFolder: async () => {
      const picked = await window.skylla.pickFolder();
      if (!picked) return;
      await ensureTrust(picked);
      setDir(picked);
    },
  };
}
