import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { getProvider } from './providers/index.js';

// Panel colors cycle; a worker keeps its color across recycles (continuity).
export const COLORS = ['cyan', 'green', 'yellow', 'magenta', 'blue', 'red'];

let nextWorkerNum = 1;

export class Worker extends EventEmitter {

  constructor({ name, model, effort, cwd, color, systemPrompt, permissionMode, settingsFile, disallowedTools,
                direct, hostsDir, runDir, provider = 'claude', getBudget, checkTurn }) {
    super();
    this.provider = provider;
    this.runDir = runDir;
    this.getBudget = getBudget;
    this.checkTurn = checkTurn;
    this.adapter = getProvider(provider);
    this.direct = !!direct;
    this.hostsDir = hostsDir ?? join(tmpdir(), 'skylla-hosts');
    this.disallowedTools = disallowedTools ?? [];
    this.permissionMode = permissionMode ?? 'acceptEdits';
    this.effectiveMode = null;
    this.settingsFile = settingsFile;
    this.name = name ?? `w${nextWorkerNum++}`;
    this.model = model;
    this.effort = effort;
    this.cwd = cwd;
    this.color = color ?? COLORS[(nextWorkerNum - 2) % COLORS.length];
    this.systemPrompt = systemPrompt;

    this.generation = 0;        // bumped on each recycle
    this.sessionIds = [];       // lineage, for the manifest
    this.status = 'idle';       // idle | running | done | error | killed
    this.cost = 0;              // cumulative USD across generations
    this.generationCost = 0;
    this.contextTokens = 0;     // latest known context size
    this.startedAt = null;
    this.lines = [];            // rendered output tail
    this.recyclePending = false;

    this.session = null;
    this.ready = false;
    this.pendingSends = [];
    this.opening = false;
  }

  get active() { return !!this.session; }
  get pid() { return this.session?.pid; }
  get hostPid() { return this.session?.hostPid; }
  get permRequests() { return this.session?.permRequests ?? []; }
  get contextPct() {
    const limit = this.contextLimit ?? this.adapter.contextLimitFor?.(this.model);
    return limit && this.contextTokens != null ? Math.min(100, Math.round(this.contextTokens / limit * 100)) : null;
  }

  get burnPerMin() {
    if (!this.startedAt || this.generationCost === 0) return 0;
    const mins = (Date.now() - this.startedAt) / 60_000;
    return mins > 0.05 ? this.generationCost / mins : 0;
  }

  start(prompt) { return this.open({ prompt }); }
  resume(prompt) { return this.open({ prompt, resume: true }); }
  attach(meta) { return this.open({ resume: true, meta }); }
  recover(recovery) { return this.open({ recovery }); }

  // Opening reserves a slot immediately. Only a ready session owns an ID and accepts input.
  open({ prompt, resume = false, meta, recovery }) {
    if (this.active) throw new Error(`${this.name} already running`);
    const id = resume ? this.sessionIds.at(-1) : undefined;
    if (resume && !id) throw new Error(`${this.name} has no session to resume`);
    if (meta && !this.adapter.capabilities.attach) throw new Error('Live attachment unsupported');
    if (resume && !this.adapter.capabilities.resume) throw new Error('Resume unsupported');
    if (resume && !this.lines.length && !this.cleared) this.loadHistory(id);
    const session = this.session = this.adapter.createSession({
      name: this.name, cwd: this.cwd, model: this.model, effort: this.effort,
      permissionMode: this.permissionMode, systemPrompt: this.systemPrompt,
      generation: this.generation + (resume ? 0 : 1),
      direct: this.direct, hostsDir: this.hostsDir, settingsFile: this.settingsFile,
      runDir: this.runDir,
      disallowedTools: this.disallowedTools,
      getBudget: this.getBudget, checkTurn: model => this.checkTurn?.(this, model),
      isHandoff: text => this.handoffPrompt === text,
      writeHandoff: content => {
        if (!this.handoffFile || this.handoffWritten || typeof content !== 'string' || !content.trim() ||
            Buffer.byteLength(content) > 24_000 || this.session !== session) return false;
        writeFileSync(this.handoffFile, content, { flag: 'wx', mode: 0o600 });
        this.handoffWritten = true;
        return true;
      },
    });
    this.status = 'running';
    this.startedAt = this.lastActivity = meta?.startedAt ?? Date.now();
    this.generationCost = 0;
    if (this.provider === 'openai') {
      this.contextTokens = null;
      this.contextLimit = null;
    }
    this.effectiveMode = null;
    this.ready = false;
    this.opening = !resume;
    if (!resume) this.emit('opening');
    if (prompt != null) this.pendingSends.unshift(prompt);

    // Ignore callbacks from a retired session, including late startup and control replies.
    const listen = (event, fn) => session.on(event, (...args) => {
      if (this.session === session && (this.status !== 'killed' || event === 'exit')) fn(...args);
    });
    const syncSettings = () => {
      this.model = session.model ?? this.model;
      this.effectiveMode = session.effectiveMode ?? null;
    };
    const exit = event => {
      if (this.session !== session) return;
      if (!this.ready && this.status === 'running') {
        this.status = 'error';
        this.pendingSends = [];
        this.pushLine('[skylla] session exited before initialization');
      }
      this.session = null;
      if (this.meteringPending) {
        this.meteringGap ??= 'A Codex turn ended without a confirmed usage boundary.';
        this.meteringPending = false;
      }
      this.progress = null;
      this.ready = false;
      if (this.status === 'running') this.status = event.code === 0 ? 'done' : 'error';
      this.compacting = false;
      this.pendingCompact = null;
      const replace = this.afterExit;
      this.afterExit = null;
      this.emit('exit', event);
      replace?.();
      this.emit('update');
    };
    const fail = err => {
      if (this.session !== session || this.status === 'killed') return;
      this.pushLine('[skylla] session failed: ' + err.message);
      this.pendingSends = [];
      this.status = 'error';
      if (this.provider !== 'openai' || !session.pid) exit({ code: 1 });
      session.kill();
    };
    listen('ready', nativeId => {
      if (this.ready) return;
      if (typeof nativeId !== 'string' || !nativeId || (resume && id !== nativeId)) return fail(new Error('Invalid session identity'));
      if (!resume) {
        this.sessionIds.push(nativeId);
        this.generation++;
      }
      const title = meta ? 'reattached' : resume ? 'resumed' : 'gen ' + this.generation;
      this.pushLine(`--- ${title} · session ${nativeId.slice(0, 8)} ---`);
      this.opening = false;
      this.ready = true;
      this.status = 'idle';
      syncSettings();
      this.emit('ready', nativeId, { resume });
      for (const text of this.pendingSends.splice(0)) this.send(text);
      this.emit('update');
    });
    listen('update', () => { syncSettings(); this.emit('update'); });
    listen('line', line => this.pushLine(line));
    listen('activity', () => { this.lastActivity = Date.now(); });
    listen('context', tokens => { this.contextTokens = tokens; });
    listen('compacted', () => {
      this.contextTokens = 0;
      this.recyclePending = false;
      this.snoozeUntilPct = 0;
      this.pushLine('[skylla] context compacted · same session');
    });
    const gap = reason => {
      if (this.meteringGap) return;
      this.meteringGap = reason;
      this.pushLine('[skylla] usage incomplete: ' + reason);
      this.emit('metering');
    };
    listen('meteringGap', gap);
    listen('meteredBoundary', () => {
      this.meteringPending = false;
      this.emit('metering');
    });
    listen('usage', ({ costDelta, total, threadId, turnId, contextTokens, contextLimit }) => {
      this.cost += costDelta ?? 0;
      this.generationCost += costDelta ?? 0;
      if (threadId) {
        this.usageCheckpoint = { threadId, turnId, model: this.model, total };
        this.contextTokens = contextTokens;
        this.contextLimit = contextLimit;
        if (costDelta == null) gap('Codex usage has no verified API-equivalent rate.');
        else this.emit('metering');
        this.emit('update');
      }
    });
    listen('running', () => {
      this.status = 'running';
      if (this.provider === 'openai') {
        this.meteringPending = true;
        this.emit('metering');
      }
      this.emit('update');
    });
    listen('blocked', reason => {
      this.status = 'idle';
      this.compacting = false;
      this.pushLine('[skylla] ' + reason);
      this.emit('turnBlocked');
      this.emit('update');
    });
    listen('progress', fragment => {
      const previous = fragment && this.progress?.id === fragment.id ? this.progress.text : '';
      this.progress = fragment ? { id: fragment.id, text: (previous + fragment.delta).slice(-4096) } : null;
      this.emit('update');
    });
    for (const event of ['text', 'shell', 'ratelimit'])
      listen(event, data => this.emit(event, data));
    listen('result', result => {
      this.progress = null;
      this.status = result.failed ? 'error' : 'idle';
      this.compacting = false;
      this.emit('result', result);
      if (this.session !== session || !this.ready) return;
      if (this.pendingCompact != null) {
        const focus = this.pendingCompact;
        this.pendingCompact = null;
        this.compact(focus);
        return;
      }
      if (this.effortRestartPending && this.session === session) this.restartForEffort();
      else if (!this.compacting) for (const text of this.pendingSends.splice(0)) this.send(text);
    });
    listen('exit', exit);
    listen('failure', fail);
    try {
      const opening = session.open({ id, meta, recovery, cleared: this.cleared });
      opening?.catch(fail);
    } catch (err) { fail(err); }
    return this.ready ? this.sessionIds.at(-1) : undefined;
  }

  send(text) {
    if (!this.ready || this.compacting || this.pendingCompact != null) { this.pendingSends.push(text); return; }
    if (this.cleared) {
      this.cleared = false;
      this.emit('firstInput');
    }
    const flat = text.length > 2000 ? text.slice(0, 2000) + ' …[truncated]' : text;
    this.pushLine(`> ${flat}`);
    this.status = 'running';
    this.session.send(text);
    this.emit('update');
  }

  compact(focus = '') {
    if (!this.session?.compact || !this.ready) return this.unsupported('compact right now');
    if (this.handoffFile || this.escalating || this.compacting || this.pendingCompact != null)
      return this.unsupported('start another context operation');
    if (focus && !this.adapter.capabilities.compactFocus) return this.unsupported('compact with focus instructions');
    if (this.status === 'running') {
      this.pendingCompact = focus;
      this.pushLine('[skylla] /compact queued for the end of this turn');
      return;
    }
    this.compacting = true;
    this.status = 'running';
    this.pushLine('[skylla] compacting in place…');
    this.session.compact(focus);
  }

  // A later /clear supersedes an in-flight handoff or effort restart.
  replaceSession(start) {
    if (!this.active) return start();
    this.afterExit = start;
    this.terminate();
  }

  clear() {
    this.pendingSends = [];
    this.lastReply = null;
    this.handoffFile = this.swapTo = this.lastReport = null;
    this.recyclePending = false;
    this.snoozeUntilPct = 0;
    this.cleared = true;
    if (this.provider === 'openai') this.historyStart = this.sessionIds.length + 1;
    this.replaceSession(() => {
      this.lines = [];
      this.contextTokens = 0;
      this.pushLine('[skylla] context cleared · awaiting input');
      this.start();
    });
  }

  pushLine(line) {
    this.lines.push(line);
    // deep buffer: snapshots only broadcast a small tail; the rest is served
    // on demand (/lines) when the user scrolls a tile to the top
    if (this.lines.length > 5000) this.lines.splice(0, this.lines.length - 5000);
  }

  loadHistory(sessionId) {
    const h = this.adapter.readHistory?.(this.cwd, sessionId);
    if (!h) return;
    if (h.contextTokens !== null && !this.contextTokens) this.contextTokens = h.contextTokens;
    if (!h.lines.length) return;
    this.pushLine(`--- history · session ${sessionId.slice(0, 8)} ---`);
    for (const l of h.lines.slice(-190)) this.pushLine(l);
  }

  unsupported(action) {
    this.pushLine(`[skylla] ${this.adapter.label} cannot ${action} in this session`);
    this.emit('update');
    return false;
  }

  respondPermission(allow, answers, id) {
    return this.session?.respondPermission?.(allow, answers, id) ?? false;
  }

  answerAll(text) { return this.session?.answerAll?.(text) ?? false; }

  setEffort(level) {
    const mode = this.adapter.capabilities.effort;
    if (!mode || (this.active && !this.ready)) return this.unsupported('change effort');
    if (mode !== 'restart' && this.active && !this.session.setEffort?.(level))
      return this.unsupported('change effort');
    this.effort = level;
    if (!this.active || mode !== 'restart') return true;
    if (this.status === 'running') {
      this.effortRestartPending = true;
      this.pushLine(`[skylla] effort ${level} applies when this turn finishes`);
    } else this.restartForEffort();
    return true;
  }

  restartForEffort() {
    this.effortRestartPending = false;
    this.replaceSession(() => {
      try { this.resume(); this.pushLine(`[skylla] now at effort ${this.effort} (conversation kept)`); }
      catch (e) { this.pushLine(`[skylla] effort change failed: ${e.message}`); }
      this.emit('update');
    });
  }

  setModel(model) {
    if (!this.adapter.capabilities.model || (this.active && !this.ready)) return this.unsupported('change model');
    if (this.active) this.session.setModel(model);
    else this.model = model;
    return true;
  }

  setPermissionMode(mode) {
    if (!this.adapter.capabilities.mode || (this.active && !this.ready)) return this.unsupported('change mode');
    this.permissionMode = mode;
    this.session?.setPermissionMode(mode);
    return true;
  }

  interrupt() {
    this.pendingCompact = null;
    if (this.active && !this.ready) return this.kill();
    this.session?.interrupt();
  }

  kill() {
    this.afterExit = null;
    this.terminate();
  }

  terminate() {
    if (!this.active) return;
    if (this.status === 'killed') return;
    this.ready = false;
    this.status = 'killed';
    this.pendingSends = [];
    this.effortRestartPending = false;
    this.session.kill();
  }
}
