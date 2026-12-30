import { resolveClaudeCommand } from '../claude-bin.js';
import { contextLimitFor } from '../pricing.js';
import { readHistory, readTranscript, firstUserMessage } from '../util/transcript.js';
import { ClaudeSession } from './claude/session.js';
import { openai } from './openai/session.js';
import { MODEL_ALIASES, ORCHESTRATOR_PROMPT, WORKER_PROMPT } from './claude/policy.js';

const providers = new Map();
export const selectableProviders = () => ['claude', 'openai'].map(id => ({
  id, label: getProvider(id).label,
}));

// Registration is local to the application. Never resolve module paths from user input.
export function registerProvider(provider) {
  if (!provider?.id || typeof provider.createSession !== 'function' || providers.has(provider.id))
    throw new Error('Invalid or duplicate provider: ' + provider?.id);
  providers.set(provider.id, provider);
}

export function getProvider(id = 'claude') {
  const provider = providers.get(id);
  if (!provider) throw new Error('Unknown provider: ' + id);
  return provider;
}

registerProvider({
  id: 'claude',
  label: 'Claude Code',
  available: () => !!resolveClaudeCommand(),
  auth: {
    command: () => {
      const command = resolveClaudeCommand();
      return command && { bin: command.cmd, args: command.pre };
    },
    loginArgs: ['auth', 'login'],
    statusArgs: ['auth', 'status'],
    status: stdout => {
      try {
        const { loggedIn } = JSON.parse(stdout);
        if (typeof loggedIn === 'boolean') return loggedIn ? 'signed-in' : 'signed-out';
      } catch { /* Unrecognized CLI output. */ }
      return 'unknown';
    },
  },
  models: MODEL_ALIASES,
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  modes: ['acceptEdits', 'manual', 'auto', 'bypassPermissions'],
  prompts: { orchestrator: ORCHESTRATOR_PROMPT, worker: WORKER_PROMPT },
  capabilities: { attach: true, resume: true, effort: 'restart', model: true, mode: true, compactFocus: true },
  createSession: options => new ClaudeSession(options),
  readHistory, readTranscript, firstUserMessage, contextLimitFor,
});
registerProvider(openai);
