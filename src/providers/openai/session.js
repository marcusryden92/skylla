import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { CodexClient } from './client.js';
import { resolveCodexCommand } from './command.js';

// A conservative private adapter. Public launch waits for the permissions and budget work.
export class CodexSession extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.client = new CodexClient(options);
    this.queue = [];
    this.turn = null;
    this.client.on('request', message => this.deny(message));
    this.client.on('notification', message => this.notify(message));
    this.client.on('failure', err => this.fail(err));
    this.client.on('exit', event => {
      if (!this.stopping) this.fail(new Error('Codex exited unexpectedly. Check the CLI and sign-in.'));
      this.emit('exit', event);
    });
  }

  get pid() { return this.client.pid; }

  async open({ id, meta }) {
    if (id || meta) throw new Error('Codex recovery is not available yet');
    const { cwd, model, effort, systemPrompt } = this.options;
    this.models = await this.client.connect();
    const chosen = model && model !== 'auto'
      ? this.models.find(m => m.id === model) : this.models.find(m => m.isDefault);
    if (!chosen) throw new Error('Codex model unavailable. Choose a model available to this ChatGPT account.');
    if (effort && !chosen.efforts.includes(effort)) throw new Error('Unsupported Codex reasoning effort');
    const started = await this.client.request('thread/start', {
      model: chosen.id, modelProvider: 'openai', cwd, developerInstructions: systemPrompt,
      sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false,
    });
    if (!started?.thread?.id || typeof started.thread.id !== 'string' ||
        started.modelProvider !== 'openai' || started.model !== chosen.id ||
        typeof started.cwd !== 'string' || resolve(started.cwd) !== resolve(cwd) ||
        started.sandbox?.type !== 'readOnly' || started.sandbox.networkAccess ||
        started.approvalPolicy !== 'never')
      throw new Error('Codex returned an unexpected model, workspace or permission policy. No prompt was sent.');
    this.threadId = started.thread.id;
    this.model = started.model;
    this.effectiveMode = 'read-only';
    this.emit('ready', this.threadId);
  }

  deny({ id, method }) {
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method))
      this.client.write({ id, result: { decision: 'decline' } });
    else if (method === 'item/permissions/requestApproval')
      this.client.write({ id, result: { permissions: {}, scope: 'turn' } });
    else this.client.write({ id, error: { code: -32601, message: 'Unsupported request' } });
  }

  send(text) {
    this.queue.push({ text });
    this.pump();
  }

  compact() {
    this.queue.push({ compact: true });
    this.pump();
  }

  async pump() {
    if (this.turn || !this.queue.length || this.stopping) return;
    const { text, compact = false } = this.queue.shift();
    const turn = this.turn = { compact, items: new Set(), output: new Map(), early: [], bytes: 0 };
    this.emit('running');
    try {
      if (compact) {
        // The RPC only acknowledges submission. turn/started supplies the native turn ID.
        await this.client.request('thread/compact/start', { threadId: this.threadId });
        if (!this.stopping && this.turn === turn && !turn.id)
          turn.timer = setTimeout(() => this.fail(new Error('Codex compaction did not start')), this.client.timeout);
        return;
      }
      const result = await this.client.request('turn/start', {
        threadId: this.threadId, input: [{ type: 'text', text }],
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
    if (!turn.id) return;
    turn.interruptSent = true;
    this.client.request('turn/interrupt', { threadId: this.threadId, turnId: turn.id })
      .catch(err => { if (this.turn === turn) this.fail(err); });
  }

  notify(message) {
    const { method, params: p } = message;
    const turn = this.turn;
    if (!turn || this.stopping || p?.threadId !== this.threadId) return;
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
    if ((method === 'turn/completed' ? p.turn?.id : p.turnId) !== turn.id) return;
    this.emit('activity');
    if (method === 'item/agentMessage/delta' && !turn.items.has(p.itemId)) {
      this.emit('progress', { id: p.itemId, delta: p.delta });
    } else if (method === 'item/commandExecution/outputDelta' && !turn.items.has(p.itemId)) {
      turn.output.set(p.itemId, ((turn.output.get(p.itemId) ?? '') + p.delta).slice(-8192));
    } else if (method === 'item/completed') {
      this.item(turn, p.item);
    } else if (method === 'turn/completed') {
      if (!Array.isArray(p.turn.items)) return this.fail(new Error('Malformed Codex turn completion'));
      for (const item of p.turn.items) this.item(turn, item);
      const status = turn.cancel ? 'interrupted' : p.turn.status;
      if (status === 'completed' && turn.compacted) this.emit('compacted');
      if (status === 'completed' && turn.compact && !turn.compacted) this.emit('line', '[skylla] Codex did not confirm compaction');
      if (status === 'completed' && turn.final && !turn.compact) this.emit('text', turn.final);
      if (status !== 'completed') this.emit('line', status === 'interrupted' ? '[skylla] interrupted' : '[skylla] Codex turn failed');
      this.turn = null;
      this.emit('result', { failed: !['completed', 'interrupted'].includes(status), status, compact: turn.compact });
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
    this.queue = [];
    this.client.close();
  }
}

export const openai = {
  id: 'openai', label: 'OpenAI · Codex',
  available: () => !!resolveCodexCommand(),
  capabilities: { attach: false, resume: false, model: false, mode: false, effort: false },
  createSession: options => new CodexSession(options),
};
