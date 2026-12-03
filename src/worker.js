// One claude session: its lifecycle (start, resume, attach, kill), what its
// stream-json events mean (output lines, cost, context, permission prompts) and
// the controls sent back to it. How the bytes travel is transport.js's business.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { contextLimitFor } from './pricing.js';
import { DirectTransport, HostedTransport, lineSplitter } from './transport.js';
import { usageTokens, toolResultText, shellPreview, summarizeInput } from './util/stream.js';
import { readHistory } from './util/transcript.js';

// Panel colors cycle; a worker keeps its color across recycles (continuity).
export const COLORS = ['cyan', 'green', 'yellow', 'magenta', 'blue', 'red'];

let nextWorkerNum = 1;

export class Worker extends EventEmitter {
  constructor({ name, model, cwd, color, systemPrompt, permissionMode, settingsFile, disallowedTools, direct, hostsDir }) {
    super();
    // --- configuration ---
    this.name = name ?? `w${nextWorkerNum++}`;
    this.model = model;
    this.cwd = cwd;
    this.color = color ?? COLORS[(nextWorkerNum - 2) % COLORS.length];
    this.systemPrompt = systemPrompt;
    this.effort = null;         // launch flag, see setEffort
    this.permissionMode = permissionMode ?? 'acceptEdits'; // requested mode
    this.settingsFile = settingsFile;
    this.disallowedTools = disallowedTools ?? []; // e.g. the orchestrator: no built-in subagents
    // direct: claude is our child (dies with skylla). Otherwise a detached
    // host.js owns it and we talk over a named pipe, so it survives restarts.
    this.direct = !!direct;
    this.hostsDir = hostsDir ?? join(tmpdir(), 'skylla-hosts');

    // --- the session ---
    this.generation = 0;        // bumped on each recycle
    this.sessionIds = [];       // lineage, for the manifest
    this.status = 'idle';       // idle | running | done | error | killed
    this.effectiveMode = null;  // what the CLI actually runs (auto can be refused per model)
    this.cost = 0;              // cumulative USD across generations
    this.generationCost = 0;
    this.contextTokens = 0;     // latest known context size
    this.startedAt = null;
    this.lastActivity = null;   // time of the last stream event, for the stall watchdog
    this.lines = [];            // rendered output tail

    // --- the live process ---
    this.transport = null;      // set while a claude process exists (see transport.js)
    this.procCost = 0;          // last total_cost_usd from this process; null = not seen yet (reattach)
    this.pendingSends = [];     // prompts sent while no process is up, delivered on the next launch
    this.permRequests = [];     // can_use_tool prompts awaiting the user, oldest first
    this.controlReplies = new Map(); // request_id -> callback, for control requests we sent
    this.toolUses = new Map();  // tool_use id -> { name, cmd }, to make sense of the result that follows
    this.effortRestartPending = false;

    // --- set by the app layer (app/workers.js, app/orch.js, app/monitors.js) ---
    this.handoffFile = null;
    this.swapTo = null;
    this.lastReport = null;
    this.stallFlagged = false;
    this.escalating = false;
    this.pendingModel = null;
    this.preEscalation = null;
  }

  get live() { return !!this.transport; }

  get canWrite() { return !!this.transport?.writable; }

  get contextPct() { return Math.min(100, Math.round((this.contextTokens / contextLimitFor(this.model)) * 100)); }

  get burnPerMin() {
    if (!this.startedAt || this.generationCost === 0) return 0;
    const mins = (Date.now() - this.startedAt) / 60_000;
    return mins > 0.05 ? this.generationCost / mins : 0;
  }

  // ---------- lifecycle ----------

  start(prompt) {
    if (this.live) throw new Error(`${this.name} already running`);
    const sessionId = randomUUID();
    this.sessionIds.push(sessionId);
    this.generation += 1;
    this.pushLine(`--- gen ${this.generation} · session ${sessionId.slice(0, 8)} ---`);
    this.launch(['--session-id', sessionId]);
    this.status = 'running';
    this.send(prompt);
    this.flushPending();
    return sessionId;
  }

  // Reopen the most recent session (full history reloaded by the CLI).
  // Without a prompt, the session sits idle awaiting @@SEND / user input.
  resume(prompt) {
    if (this.live) throw new Error(`${this.name} already running`);
    const sessionId = this.sessionIds.at(-1);
    if (!sessionId) throw new Error(`${this.name} has no session to resume`);
    // after a skylla restart the panel is empty: replay the session's saved
    // transcript so the conversation is visible, not just what comes next
    if (!this.lines.length) this.loadHistory(sessionId);
    this.pushLine(`--- resumed · session ${sessionId.slice(0, 8)} ---`);
    this.launch(['--resume', sessionId]);
    this.status = prompt ? 'running' : 'idle';
    if (prompt) this.send(prompt);
    this.flushPending();
    return sessionId;
  }

  // Reattach to a host that survived a skylla restart (meta = its <name>.meta.json).
  attach(meta) {
    if (this.live) throw new Error(`${this.name} already running`);
    const sessionId = this.sessionIds.at(-1);
    if (!this.lines.length && sessionId) this.loadHistory(sessionId);
    this.pushLine(`--- reattached · session ${String(sessionId ?? '?').slice(0, 8)} (still running) ---`);
    this.generationCost = 0;
    this.procCost = null; // the process's running total includes spend already counted
    this.startedAt = meta.startedAt ?? Date.now();
    this.effectiveMode = this.permissionMode;
    this.status = 'idle';
    this.bind(HostedTransport.attach({ name: this.name, hostsDir: this.hostsDir, meta }));
    this.flushPending();
    this.emit('update');
  }

  // Start a claude process on this session.
  launch(sessionArgs) {
    this.generationCost = 0;
    this.procCost = 0;
    this.startedAt = Date.now();
    const args = [
      '-p',
      '--input-format', 'stream-json',   // persistent: prompts arrive as JSON lines on stdin
      '--output-format', 'stream-json',
      '--verbose',
      ...sessionArgs,
      // always launch in acceptEdits, then switch: a mode the model can't run
      // (auto on haiku) is refused with an error instead of failing the launch
      '--permission-mode', 'acceptEdits',
      '--allow-dangerously-skip-permissions', // makes bypass switchable mid-session; doesn't enable it
      '--permission-prompt-tool', 'stdio', // tools outside the mode prompt via control_request instead of auto-deny
    ];
    if (this.model) args.push('--model', this.model);
    if (this.effort) args.push('--effort', this.effort);
    if (this.disallowedTools.length) args.push('--disallowedTools', this.disallowedTools.join(','));
    if (this.settingsFile) args.push('--settings', this.settingsFile); // mechanical guards (deny rules)

    const env = { ...process.env };
    delete env.CLAUDECODE; // allow spawning workers even when skylla itself was started from inside a Claude Code session
    const opts = { name: this.name, cwd: this.cwd, args, systemPrompt: this.systemPrompt, env };
    this.bind(this.direct ? new DirectTransport(opts) : HostedTransport.launch({ ...opts, hostsDir: this.hostsDir }));
    this.effectiveMode = 'acceptEdits';
    if (this.permissionMode !== 'acceptEdits') this.setPermissionMode(this.permissionMode);
    this.emit('update');
  }

  bind(transport) {
    this.transport = transport;
    transport.on('data', lineSplitter(line => {
      let ev;
      try { ev = JSON.parse(line); } catch { this.pushLine(line); return; }
      this.onEvent(ev);
    }));
    transport.on('stderr', text => this.pushLine(text.trim()));
    transport.on('note', text => { this.pushLine(`[skylla] ${text}`); this.emit('update'); });
    transport.on('exit', (code, spawnError) => {
      this.transport = null;
      if (spawnError) {
        this.pushLine(`[skylla] spawn error: ${spawnError.message}`);
        this.status = 'error';
      } else if (this.status === 'running') {
        this.status = code === 0 ? 'done' : 'error';
      }
      this.emit('exit', { code });
      this.emit('update');
    });
  }

  kill() {
    if (!this.live) return;
    this.status = 'killed';
    this.transport.kill();
  }

  // ---------- talking to claude ----------

  writeJson(obj) { this.transport?.write(JSON.stringify(obj) + '\n'); }

  // Send a user turn to the live session (keeps stdin open between turns).
  // If the process is mid-recycle, queue the message for the next generation.
  send(text) {
    if (!this.live) { this.pendingSends.push(text); return; }
    // echo the full incoming prompt into the panel (UI offers collapse for chunky ones)
    const flat = text.length > 2000 ? text.slice(0, 2000) + ' …[truncated]' : text;
    this.pushLine(`> ${flat}`);
    this.writeJson({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    this.status = 'running';
    this.emit('update');
  }

  flushPending() {
    for (const text of this.pendingSends.splice(0)) this.send(text);
  }

  // Send a control request to the CLI. onReply(ok, error) runs when it answers.
  control(subtype, payload, onReply) {
    if (!this.canWrite) return;
    const id = `${subtype}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (onReply) this.controlReplies.set(id, onReply);
    this.writeJson({ type: 'control_request', request_id: id, request: { subtype, ...payload } });
  }

  // Esc-equivalent: stop the current turn, session stays alive for the next prompt.
  interrupt() {
    if (!this.canWrite) return;
    this.control('interrupt');
    this.pushLine('[skylla] interrupt sent');
    this.emit('update');
  }

  // Switch permission mode on the live session; also used for the next launch.
  setPermissionMode(mode) {
    this.permissionMode = mode;
    this.control('set_permission_mode', { mode }, (ok, error) => {
      if (!ok) return this.pushLine(`[skylla] mode ${mode} refused: ${error} (staying in ${this.effectiveMode})`);
      this.effectiveMode = mode;
      if (mode === 'bypassPermissions') while (this.permRequests.length) this.respondPermission(true);
    });
  }

  // Switch model on the live session, keeping the whole conversation (CLI set_model).
  setModel(model) {
    if (!this.live) { this.model = model; return; }
    this.control('set_model', { model }, (ok, error) => {
      if (!ok) return this.pushLine(`[skylla] model switch refused: ${error}`);
      this.model = model;
      this.pushLine(`[skylla] now on ${model} (conversation kept)`);
    });
  }

  // Effort is a launch flag, so changing it reopens the same session with
  // --resume (conversation kept). Mid-turn, it waits for the turn to finish.
  setEffort(level) {
    this.effort = level;
    if (!this.live || !this.sessionIds.length) return;
    if (this.status === 'running') {
      this.effortRestartPending = true;
      this.pushLine(`[skylla] effort ${level} applies when this turn finishes`);
      return;
    }
    this.restartForEffort();
  }

  restartForEffort() {
    this.effortRestartPending = false;
    this.once('exit', () => {
      try { this.resume(); this.pushLine(`[skylla] now at effort ${this.effort} (conversation kept)`); }
      catch (e) { this.pushLine(`[skylla] effort change failed: ${e.message}`); }
      this.emit('update');
    });
    this.status = 'idle';
    this.transport.kill();
  }

  // Answer the oldest pending can_use_tool prompt (wire shape verified against cli.js).
  respondPermission(allow) {
    const req = this.permRequests.shift();
    if (!req || !this.canWrite) return;
    this.writeJson({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: req.id,
        response: allow
          ? { behavior: 'allow', updatedInput: req.input }
          : { behavior: 'deny', message: 'Denied by the user in skylla.' },
      },
    });
    this.pushLine(`[skylla] ${allow ? 'allowed' : 'denied'}: [${req.tool}]`);
    this.emit('update');
  }

  // ---------- reading claude ----------

  onEvent(ev) {
    this.lastActivity = Date.now(); // any stream event counts as liveness
    if (ev.type === 'system' && ev.subtype === 'init') {
      this.model = ev.model ?? this.model;
    } else if (ev.type === 'assistant') {
      const msg = ev.message;
      if (msg?.usage) this.contextTokens = usageTokens(msg.usage);
      for (const block of msg?.content ?? []) {
        if (block.type === 'text' && block.text) {
          for (const l of block.text.split('\n')) this.pushLine(l);
          this.emit('text', block.text);
        } else if (block.type === 'tool_use') {
          this.pushLine(`[${block.name}] ${summarizeInput(block.input, this.cwd)}`);
          this.toolUses.set(block.id, { name: block.name, cmd: block.input?.command });
          if (this.toolUses.size > 50) this.toolUses.delete(this.toolUses.keys().next().value);
        }
      }
    } else if (ev.type === 'user') {
      // tool results come back as user turns; surface shell output
      for (const block of ev.message?.content ?? []) {
        if (block?.type !== 'tool_result') continue;
        const meta = this.toolUses.get(block.tool_use_id);
        if (!meta || meta.name !== 'Bash') continue;
        const out = toolResultText(block);
        if (out) this.pushLine(shellPreview(out));
        this.emit('shell', { cmd: meta.cmd ?? '', out });
      }
    } else if (ev.type === 'control_response') {
      const id = ev.response?.request_id;
      const onReply = this.controlReplies.get(id);
      this.controlReplies.delete(id);
      onReply?.(ev.response.subtype === 'success', ev.response.error ?? 'unknown error');
    } else if (ev.type === 'control_request' && ev.request?.subtype === 'can_use_tool') {
      const req = { id: ev.request_id, tool: ev.request.tool_name, input: ev.request.input ?? {} };
      this.permRequests.push(req);
      this.pushLine(`[skylla] PERMISSION NEEDED: [${req.tool}] ${summarizeInput(req.input, this.cwd)}`);
    } else if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
      this.emit('ratelimit', ev.rate_limit_info); // fresh plan usage, sent with every API call
    } else if (ev.type === 'result') {
      if (typeof ev.total_cost_usd === 'number') {
        // total_cost_usd is cumulative for the process, not per turn: add only the delta.
        // After a reattach the first total is just the baseline: earlier spend is already in this.cost
        const delta = Math.max(0, ev.total_cost_usd - (this.procCost ?? ev.total_cost_usd));
        this.procCost = ev.total_cost_usd;
        this.cost += delta;
        this.generationCost += delta;
      }
      this.status = ev.is_error ? 'error' : 'idle'; // idle = session alive, awaiting next turn
      this.emit('result', ev);
      if (this.effortRestartPending && this.live) this.restartForEffort();
    }
    this.emit('update');
  }

  pushLine(line) {
    this.lines.push(line);
    // deep buffer: snapshots only broadcast a small tail; the rest is served
    // on demand (/lines) when the user scrolls a tile to the top
    if (this.lines.length > 5000) this.lines.splice(0, this.lines.length - 5000);
  }

  // Replay the session's saved transcript into the panel (see util/transcript.js).
  loadHistory(sessionId) {
    const h = readHistory(this.cwd, sessionId);
    if (!h) return;
    if (h.contextTokens !== null && !this.contextTokens) this.contextTokens = h.contextTokens;
    if (!h.lines.length) return;
    this.pushLine(`--- history · session ${sessionId.slice(0, 8)} ---`);
    for (const l of h.lines.slice(-190)) this.pushLine(l);
  }
}
