import { EventEmitter } from 'node:events';
import { CodexApprovals } from './approvals.js';
import { checkConfig, modes, policyFor, verifyPolicy } from './policy.js';
import { CodexClient } from './client.js';
import { resolveCodexCommand } from './command.js';
import { meterUsage, modelBudgetError, quotaWindows } from './usage.js';
import { RecoveryRecord, codexHistory, firstCodexMessage, recoveryInput } from './recovery.js';

// Public launch waits for metering and recovery.
export class CodexSession extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.client = new CodexClient(options);
    this.queue = [];
    this.turn = null;
    this.approvals = new CodexApprovals(this);
    this.client.on('request', message => this.notify(message));
    this.client.on('notification', message => this.notify(message));
    this.client.on('failure', err => this.fail(err));
    this.client.on('exit', event => {
      if (!this.stopping) this.fail(new Error('Codex exited unexpectedly. Check the CLI and sign-in.'));
      this.emit('exit', event);
    });
  }

  get pid() { return this.client.pid; }

  async open({ id, meta, recovery }) {
    if (id || meta) throw new Error('Codex recovery is not available yet');
    const { cwd, model, effort, systemPrompt } = this.options;
    const mode = this.options.permissionMode ?? 'manual';
    const policy = policyFor(mode);
    this.models = await this.client.connect();
    await checkConfig(this.client, cwd, mode);
    const chosen = model && model !== 'auto'
      ? this.models.find(m => m.id === model) : this.models.find(m => m.isDefault);
    if (!chosen) throw new Error('Codex model unavailable. Choose a model available to this ChatGPT account.');
    const budgetError = !recovery && modelBudgetError(chosen.id, this.options.getBudget?.());
    if (budgetError) throw new Error(budgetError);
    if (effort && !chosen.efforts.includes(effort)) throw new Error('Unsupported Codex reasoning effort');
    const started = await this.client.request('thread/start', {
      model: chosen.id, modelProvider: 'openai', cwd,
      baseInstructions: 'You are a coding assistant in Skylla. Use the provided workspace tools. Delegate only through Skylla.',
      developerInstructions: (systemPrompt || 'Work within the assigned directory.') +
        (mode === 'bypassPermissions'
          ? '\nUse skylla_run for commands, including tests, Git, and installed tools. It runs from your assigned directory without prompting. Stay within the task. Never use commands to delegate or start other agents. Check exit codes and report actual results.'
          : '\nShell execution is unavailable to all sessions. You can write tests but cannot execute them or commit. Identify unrun checks and uncommitted changes.'),
      ...policy,
    });
    if (!started?.thread?.id || typeof started.thread.id !== 'string' ||
        started.modelProvider !== 'openai' || started.model !== chosen.id)
      throw new Error('Codex returned an unexpected model or session. No prompt was sent.');
    await verifyPolicy(this.client, started, cwd, mode);
    if (this.stopping) return;
    this.threadId = started.thread.id;
    this.model = started.model;
    this.effectiveMode = mode;
    this.recovery = recovery;
    if (this.options.runDir) this.record = new RecoveryRecord(this.options.runDir, this.options, this.threadId, mode);
    this.emit('ready', this.threadId);
  }

  async readRateLimits() {
    return quotaWindows(await this.client.request('account/rateLimits/read'));
  }

  setEffort(effort) {
    if (!this.models.find(m => m.id === this.model)?.efforts.includes(effort)) return false;
    this.options.effort = effort;
    return true;
  }

  get permRequests() { return this.approvals.queue; }

  respondPermission(allow, answers, id = this.permRequests[0]?.id) {
    return this.approvals.respond(allow, answers, id);
  }

  answerAll(text) {
    const req = this.permRequests[0];
    if (req?.tool !== 'AskUserQuestion') return false;
    return this.respondPermission(true, Object.fromEntries(req.input.questions.map(q => [q.id, text])), req.id);
  }

  send(text) {
    this.queue.push({ text });
    this.pump();
  }

  compact() {
    this.queue.push({ compact: true });
    this.pump();
  }

  takeQueuedSends() {
    return this.queue.splice(0).flatMap(entry => entry.text == null ? [] : [entry.text]);
  }

  dropQueuedSend(text) {
    this.queue = this.queue.filter(entry => entry.text !== text);
  }

  async pump() {
    if (this.turn || !this.queue.length || this.stopping) return;
    const { text, compact = false } = this.queue.shift();
    const blocked = this.options.checkTurn?.(this.model);
    if (blocked) {
      this.queue = [];
      this.emit('blocked', blocked);
      return;
    }
    const turn = this.turn = { compact, handoff: !compact && this.options.isHandoff?.(text),
      items: new Set(), output: new Map(), early: [], bytes: 0 };
    try {
      this.emit('running');
      if (compact) {
        // The RPC only acknowledges submission. turn/started supplies the native turn ID.
        await this.client.request('thread/compact/start', { threadId: this.threadId });
        if (!this.stopping && this.turn === turn && !turn.id)
          turn.timer = setTimeout(() => this.fail(new Error('Codex compaction did not start')), this.client.timeout);
        return;
      }
      this.record?.start(text);
      const input = recoveryInput(this.recovery, text);
      const result = await this.client.request('turn/start', {
        threadId: this.threadId, input: [{ type: 'text', text: input }],
        effort: this.options.effort,
      });
      if (this.stopping) return;
      turn.id = result?.turn?.id;
      if (!turn.id || typeof turn.id !== 'string') throw new Error('Codex did not return a turn ID');
      for (const message of turn.early) this.notify(message);
      turn.early = [];
      if (turn.cancel && this.turn === turn) this.interrupt();
    } catch (err) { this.fail(err); }
  }

  interrupt() {
    const turn = this.turn;
    if (!turn || turn.interruptSent) return;
    turn.cancel = true;
    this.approvals.clear(true);
    if (!turn.id) return;
    turn.interruptSent = true;
    this.client.request('turn/interrupt', { threadId: this.threadId, turnId: turn.id })
      .catch(err => { if (this.turn === turn) this.fail(err); });
  }

  notify(message) {
    const { method, params: p } = message;
    if (this.stopping) return;
    if (message.id == null && method === 'account/rateLimits/updated')
      return this.emit('ratelimit', quotaWindows(p));
    const turn = this.turn;
    if (message.id != null && (!turn || turn.id || turn.compact || p?.threadId !== this.threadId))
      return this.approvals.request(message);
    if (p?.threadId !== this.threadId) return;
    if (!turn) return;
    if (turn.compact && !turn.id) {
      if (method !== 'turn/started' || !p.turn?.id) return;
      clearTimeout(turn.timer);
      turn.id = p.turn.id;
      if (turn.cancel) this.interrupt();
      return;
    }
    // A reply and its notifications can arrive in one stdout chunk, before await resumes.
    if (!turn.id) {
      turn.bytes += JSON.stringify(message).length;
      if (turn.bytes > 8 * 1024 * 1024 || turn.early.length >= 2048)
        return this.fail(new Error('Codex turn acknowledgement missing'));
      turn.early.push(message);
      return;
    }
    if (method === 'serverRequest/resolved') return this.approvals.resolve(p.requestId);
    if ((method === 'turn/completed' ? p.turn?.id : p.turnId) !== turn.id) return;
    this.emit('activity');
    if (method === 'thread/tokenUsage/updated') {
      const update = meterUsage(this.tokenCheckpoint, p.tokenUsage, turn.rerouted ? null : this.model);
      if (update.error) this.emit('meteringGap', update.error);
      else {
        this.tokenCheckpoint = update.total;
        turn.metered ||= update.advanced;
        this.emit('usage', { ...update, threadId: this.threadId, turnId: turn.id });
      }
    } else if (method === 'model/rerouted') {
      turn.rerouted = true;
      this.emit('meteringGap', 'Codex rerouted the turn to another model');
    } else if (method === 'item/agentMessage/delta' && !turn.items.has(p.itemId)) {
      this.emit('progress', { id: p.itemId, delta: p.delta });
    } else if (method === 'item/commandExecution/outputDelta' && !turn.items.has(p.itemId)) {
      turn.output.set(p.itemId, ((turn.output.get(p.itemId) ?? '') + p.delta).slice(-8192));
    } else if (method === 'item/completed') {
      this.item(turn, p.item);
    } else if (method === 'turn/completed') {
      this.approvals.clear();
      if (!Array.isArray(p.turn.items)) return this.fail(new Error('Malformed Codex turn completion'));
      for (const item of p.turn.items) this.item(turn, item);
      const status = turn.cancel ? 'interrupted' : p.turn.status;
      try { this.record?.finish(status, turn.final); }
      catch { return this.fail(new Error('Could not save Codex recovery history')); }
      if (!turn.compact && status === 'completed' && turn.final) this.recovery = null;
      if (!turn.metered) {
        this.emit('context', null);
        this.emit('meteringGap', 'Codex finished a turn without new token counts');
      }
      this.emit('meteredBoundary');
      if (status === 'completed' && turn.compacted) this.emit('compacted');
      if (status === 'completed' && turn.compact && !turn.compacted) this.emit('line', '[skylla] Codex did not confirm compaction');
      if (status === 'completed' && turn.final && !turn.compact) this.emit('text', turn.final);
      if (status !== 'completed') this.emit('line', status === 'interrupted' ? '[skylla] interrupted' : '[skylla] Codex turn failed');
      this.turn = null;
      this.emit('result', { failed: !['completed', 'interrupted'].includes(status), status, compact: turn.compact, handoff: turn.handoff });
      this.emit('update');
      this.pump();
    }
  }

  item(turn, item) {
    if (!item?.id || turn.items.has(item.id)) return;
    turn.items.add(item.id);
    if (item.type === 'contextCompaction') {
      turn.compacted = true;
    } else if (item.type === 'agentMessage' && typeof item.text === 'string') {
      this.emit('progress', null);
      for (const line of item.text.split('\n')) this.emit('line', line);
      if (item.phase === 'final_answer') turn.final = item.text;
    } else if (item.type === 'commandExecution') {
      const cmd = typeof item.command === 'string' ? item.command : '';
      const out = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : turn.output.get(item.id) ?? '';
      this.emit('line', '[Shell] ' + cmd.slice(0, 200));
      if (out) this.emit('line', '⇠ ' + out.trim().split('\n').slice(0, 2).join(' · ').slice(0, 160));
      this.emit('shell', { cmd, out });
      turn.output.delete(item.id);
    } else if (item.type === 'fileChange' && Array.isArray(item.changes)) {
      for (const change of item.changes) if (change?.path) this.emit('line', `[File ${item.status}] ${change.path}`);
    }
    this.emit('update');
  }

  fail(err) {
    if (this.stopping) return;
    this.kill();
    this.emit('failure', err);
  }

  kill() {
    clearTimeout(this.turn?.timer);
    this.stopping = true;
    this.approvals.clear();
    this.queue = [];
    this.client.close();
  }
}

export const openai = {
  id: 'openai', label: 'OpenAI · Codex',
  available: () => !!resolveCodexCommand(), modes,
  auth: {
    command: resolveCodexCommand,
    loginArgs: ['login'],
    statusArgs: ['login', 'status'],
    status: (stdout, stderr) => {
      const status = `${stdout}\n${stderr}`;
      if (/^logged in using chatgpt\b/im.test(status)) return 'signed-in';
      if (/^(?:not logged in|logged in using an api key)\b/im.test(status)) return 'signed-out';
      return 'unknown';
    },
  },
  capabilities: { attach: false, resume: false, coldResume: true, model: false, mode: false, effort: true },
  async discover(cwd, mode) {
    const client = new CodexClient({ cwd });
    try {
      const models = await client.connect();
      await checkConfig(client, cwd, mode);
      return models;
    } finally { client.close(); }
  },
  modelBudgetError,
  readRecovery: codexHistory,
  firstUserMessage: firstCodexMessage,
  createSession: options => new CodexSession(options),
};
