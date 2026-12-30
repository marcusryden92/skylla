// Command-line parsing for `skylla [options] [task]` and `skylla resume [runId]`.
import { normDir } from '../trust.js';
import { parseBudget } from './budget.js';

// permission mode for every session: ask (edits auto, shell asks) | auto | bypass | manual
export const PERM_MODES = { ask: 'acceptEdits', acceptedits: 'acceptEdits', 'bypass-edits': 'acceptEdits', auto: 'auto', bypass: 'bypassPermissions', bypasspermissions: 'bypassPermissions', yolo: 'bypassPermissions', manual: 'manual', default: 'acceptEdits' };

export function parseArgs(argv, startCwd) {
  const a = {
    cwd: normDir(startCwd),
    provider: null,
    task: null,
    budget: 10.0,
    budgetFromArgs: false,
    orchModel: 'auto',      // auto = escalation ladder; or pin with --orch-model
    recycleAt: 50,
    resumeMode: false,
    resumeRunId: null,
    useTui: false,
    host: '127.0.0.1',      // --host 0.0.0.0 (or a LAN/tailscale IP) enables remote + token auth
    autoApprove: false,     // --auto-approve skips the spend gate
    remote: false,          // --remote: internet via cloudflared tunnel if installed, else LAN IP
    permMode: 'acceptEdits',
    permModeFromArgs: false,
    directMode: false,      // --direct: claude as our own child (old transport) instead of a detached session host
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-C') a.cwd = normDir(argv[++i]);
    else if (argv[i] === '--provider') {
      a.provider = argv[++i];
      if (!['claude', 'openai'].includes(a.provider)) throw new Error('Use --provider claude or --provider openai.');
    }
    else if (argv[i] === '--effort') {
      a.effort = argv[++i];
      if (!a.effort) throw new Error('Specify a reasoning effort after --effort.');
    }
    else if (argv[i] === '--budget') { a.budget = parseBudget(argv[++i]) ?? a.budget; a.budgetFromArgs = true; }
    else if (argv[i] === '--orch-model') {
      a.orchModel = argv[++i];
      a.orchModelFromArgs = true;
      if (!a.orchModel) throw new Error('Specify a model ID after --orch-model.');
    }
    else if (argv[i] === '--recycle-at') a.recycleAt = parseInt(argv[++i], 10);
    else if (argv[i] === '--tui') a.useTui = true;
    else if (argv[i] === '--host') a.host = argv[++i];
    else if (argv[i] === '--remote') a.remote = true;
    else if (argv[i] === '--auto-approve') a.autoApprove = true;
    else if (argv[i] === '--direct') a.directMode = true;
    else if (argv[i] === '--mode') { a.permMode = PERM_MODES[String(argv[++i]).toLowerCase()] ?? a.permMode; a.permModeFromArgs = true; }
    else if (argv[i] === 'resume' && !a.resumeMode && !a.task) a.resumeMode = true;
    else if (a.resumeMode && !a.resumeRunId) a.resumeRunId = argv[i];
    else if (!a.task) a.task = argv[i];
  }
  return a;
}
