import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { writeFileSync, readFileSync, mkdirSync, existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { tmpdir, homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { contextLimitFor } from './pricing.js';
import { resolveClaudeCommand } from './claude-bin.js';

const CLAUDE = resolveClaudeCommand();
const HOST_JS = fileURLToPath(new URL('./host.js', import.meta.url));

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readMeta = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// Panel colors cycle; a worker keeps its color across recycles (continuity).
export const COLORS = ['cyan', 'green', 'yellow', 'magenta', 'blue', 'red'];

let nextWorkerNum = 1;

export class Worker extends EventEmitter {
  constructor({ name, model, cwd, color, systemPrompt, permissionMode, settingsFile, disallowedTools, direct, hostsDir }) {
    super();
    // direct: claude is our child (dies with skylla). Otherwise a detached
    // host.js owns it and we talk over a named pipe, so it survives restarts.
    this.direct = !!direct;
    this.hostsDir = hostsDir ?? join(tmpdir(), 'skylla-hosts');
    this.disallowedTools = disallowedTools ?? []; // e.g. the orchestrator: no built-in subagents
    this.permissionMode = permissionMode ?? 'acceptEdits'; // requested mode
    this.effectiveMode = null;  // what the CLI actually runs (auto can be refused per model)
    this.settingsFile = settingsFile;
    this.name = name ?? `w${nextWorkerNum++}`;
    this.model = model;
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
    this.proc = null;           // ChildProcess (direct) or host-session handle (hosted)
    this.link = null;           // hosted: { pipe, metaFile, sock, outq, hostPid, claudePid }
    this.buf = '';
    this.decoder = new StringDecoder('utf8');
  }

  get contextPct() { return Math.min(100, Math.round((this.contextTokens / contextLimitFor(this.model)) * 100)); }

  get burnPerMin() {
    if (!this.startedAt || this.generationCost === 0) return 0;
    const mins = (Date.now() - this.startedAt) / 60_000;
    return mins > 0.05 ? this.generationCost / mins : 0;
  }

  start(prompt) {
    if (this.proc) throw new Error(`${this.name} already running`);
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

  // Reattach to the most recent session (full history reloaded by the CLI).
  // Without a prompt, the session sits idle awaiting @@SEND / user input.
  resume(prompt) {
    if (this.proc) throw new Error(`${this.name} already running`);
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

  launch(sessionArgs) {
    this.generationCost = 0;
    this.procCost = 0; // last total_cost_usd seen from this process (it's a running total)
    this.procCostUnknown = false;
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
    if (!this.direct) return this.launchHosted(args, env);
    if (CLAUDE) {
      // direct spawn: argv is passed exactly, multi-line prompts included
      if (this.systemPrompt) args.push('--append-system-prompt', this.systemPrompt);
      this.proc = spawn(CLAUDE.cmd, [...CLAUDE.pre, ...args], { cwd: this.cwd, windowsHide: true, env });
    } else {
      // shell fallback: cmd.exe cuts arguments at the first newline, so the
      // system prompt goes in a file and every remaining arg is single-line
      if (this.systemPrompt) {
        const dir = join(tmpdir(), 'skylla-prompts');
        mkdirSync(dir, { recursive: true });
        const file = join(dir, `${this.name}-${process.pid}.md`);
        writeFileSync(file, this.systemPrompt);
        args.push('--append-system-prompt-file', file);
      }
      // cmd.exe quoting: embedded quotes become "" so no arg can break out of its quotes
      this.proc = spawn('claude', args.map(a => `"${String(a).replace(/"/g, '""')}"`), { cwd: this.cwd, shell: true, windowsHide: true, env });
    }
    this.proc.on('error', err => {
      this.pushLine(`[skylla] spawn error: ${err.message}`);
      this.status = 'error';
      this.proc = null;
      this.emit('exit', { code: 1 });
      this.emit('update');
    });
    this.proc.stdin.on('error', () => {}); // suppress EPIPE on dying process
    this.proc.stdout.on('data', d => this.onData(d));
    this.proc.stderr.on('data', d => this.pushLine(String(d).trim()));
    this.effectiveMode = 'acceptEdits';
    if (this.permissionMode !== 'acceptEdits') this.setPermissionMode(this.permissionMode);
    this.proc.on('close', code => {
      this.proc = null;
      if (this.status === 'running') this.status = code === 0 ? 'done' : 'error';
      this.emit('exit', { code });
      this.emit('update');
    });
    this.emit('update');
  }

  // Hosted launch: same args, but a detached host.js spawns claude and serves it on a pipe.
  launchHosted(args, env) {
    let bin = 'claude';
    if (CLAUDE) {
      if (this.systemPrompt) args.push('--append-system-prompt', this.systemPrompt);
      bin = CLAUDE.cmd;
      args = [...CLAUDE.pre, ...args];
    } else if (this.systemPrompt) {
      // host falls back to a cmd.exe spawn: multi-line args must go via a file
      const dir = join(tmpdir(), 'skylla-prompts');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${this.name}-${process.pid}.md`);
      writeFileSync(file, this.systemPrompt);
      args.push('--append-system-prompt-file', file);
    }
    mkdirSync(this.hostsDir, { recursive: true });
    const cfgFile = join(this.hostsDir, `${this.name}.json`);
    const metaFile = join(this.hostsDir, `${this.name}.meta.json`);
    const pipe = '\\\\.\\pipe\\skylla-' + process.pid + '-' + this.name + '-' + Date.now();
    writeFileSync(cfgFile, JSON.stringify({ pipe, meta: metaFile, cwd: this.cwd, args, name: this.name, bin }));
    spawn(process.execPath, [HOST_JS, cfgFile], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
    this.openLink({ pipe, metaFile });
    this.effectiveMode = 'acceptEdits';
    if (this.permissionMode !== 'acceptEdits') this.setPermissionMode(this.permissionMode);
    this.emit('update');
  }

  // Reattach to a host that survived a skylla restart (meta = its <name>.meta.json).
  attach(meta) {
    if (this.proc) throw new Error(`${this.name} already running`);
    const sessionId = this.sessionIds.at(-1);
    if (!this.lines.length && sessionId) this.loadHistory(sessionId);
    this.pushLine(`--- reattached · session ${String(sessionId ?? '?').slice(0, 8)} (still running) ---`);
    this.generationCost = 0;
    this.procCost = 0;
    this.procCostUnknown = true; // the process's running total includes spend already counted
    this.startedAt = meta.startedAt ?? Date.now();
    this.effectiveMode = this.permissionMode;
    this.status = 'idle';
    this.openLink({ pipe: meta.pipe, metaFile: join(this.hostsDir, `${this.name}.meta.json`), hostPid: meta.pid, claudePid: meta.claudePid });
    this.flushPending();
    this.emit('update');
  }

  openLink(l) {
    const link = { ...l, sock: null, outq: [], backoff: 500 };
    this.link = link;
    this.proc = { hosted: true, kill: () => this.killHost(link) };
    this.connectLink(link, Date.now() + 5000);
  }

  // Connect to the host's pipe, retrying every 150ms until `until` (the pipe appears once the host is up).
  connectLink(link, until) {
    if (this.link !== link) return;
    const sock = net.connect(link.pipe);
    let up = false;
    sock.on('error', () => {
      if (up || this.link !== link) return;
      if (Date.now() < until) setTimeout(() => this.connectLink(link, until), 150);
      else this.linkLost(link);
    });
    sock.on('connect', () => {
      up = true;
      if (this.link !== link) { sock.destroy(); return; }
      link.sock = sock;
      link.backoff = 500;
      link.lostNoted = false;
      link.decoder = new StringDecoder('utf8');
      link.buf = '';
      for (const line of link.outq.splice(0)) sock.write(line);
      sock.on('data', d => this.onHostData(link, d));
      sock.on('close', () => { if (this.link === link && link.sock === sock) this.linkLost(link); });
    });
  }

  onHostData(link, chunk) {
    link.buf += link.decoder.write(chunk);
    let idx;
    while ((idx = link.buf.indexOf('\n')) >= 0) {
      const line = link.buf.slice(0, idx).trim();
      link.buf = link.buf.slice(idx + 1);
      if (!line || this.link !== link) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.t === 'o') this.onData(Buffer.from(m.d, 'base64'));
      else if (m.t === 'e') { this.pushLine(String(Buffer.from(m.d, 'base64')).trim()); }
      else if (m.t === 'gap') this.pushLine('[skylla] output gap: host buffer overflowed while detached');
      else if (m.t === 'x') this.hostExit(link, m.code);
    }
  }

  // Pipe dropped (or never came up) without an exit envelope: host alive -> reconnect, dead -> abrupt exit.
  linkLost(link) {
    if (this.link !== link) return;
    link.sock = null;
    const meta = readMeta(link.metaFile);
    if (meta && meta.pipe === link.pipe && pidAlive(meta.pid)) {
      link.hostPid = meta.pid; link.claudePid = meta.claudePid;
      if (!link.lostNoted) { link.lostNoted = true; this.pushLine('[skylla] host link lost - reconnecting'); this.emit('update'); }
      link.backoff = Math.min(link.backoff * 2, 10_000);
      setTimeout(() => this.connectLink(link, 0), link.backoff);
    } else {
      this.hostExit(link, null);
    }
  }

  // Same as the direct proc 'close' handler.
  hostExit(link, code) {
    if (this.link !== link) return;
    this.link = null;
    link.sock?.destroy();
    this.proc = null;
    if (this.status === 'running') this.status = code === 0 ? 'done' : 'error';
    this.emit('exit', { code });
    this.emit('update');
  }

  killHost(link) {
    if (link.sock?.writable) { link.sock.write(JSON.stringify({ t: 'kill' }) + '\n'); return; }
    const meta = readMeta(link.metaFile);
    if (meta?.pipe === link.pipe) { link.hostPid = meta.pid; link.claudePid = meta.claudePid; }
    if (!link.hostPid) { link.outq.push(JSON.stringify({ t: 'kill' }) + '\n'); return; } // host still starting
    try { if (link.claudePid) process.kill(link.claudePid); } catch { /* gone */ }
    try { process.kill(link.hostPid); } catch { /* gone */ }
  }

  // Every stdin write to claude goes through here, direct or via the host.
  get canWrite() { return this.direct ? !!this.proc?.stdin?.writable : !!this.link; }

  writeToClaude(str) {
    if (!this.canWrite) return;
    if (this.direct) { this.proc.stdin.write(str); return; }
    const line = JSON.stringify({ t: 'i', d: Buffer.from(str).toString('base64') }) + '\n';
    if (this.link.sock?.writable) this.link.sock.write(line);
    else this.link.outq.push(line); // connecting/reconnecting: delivered on (re)attach
  }

  flushPending() {
    for (const t of this.pendingSends ?? []) this.send(t);
    this.pendingSends = [];
  }

  // Send a user turn to the live session (keeps stdin open between turns).
  // If the process is mid-recycle, queue the message for the next generation.
  send(text) {
    if (!this.proc) { (this.pendingSends ??= []).push(text); return; }
    // echo the full incoming prompt into the panel (UI offers collapse for chunky ones)
    const flat = text.length > 2000 ? text.slice(0, 2000) + ' …[truncated]' : text;
    this.pushLine(`> ${flat}`);
    const msg = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
    this.writeToClaude(JSON.stringify(msg) + '\n');
    this.status = 'running';
    this.emit('update');
  }

  onData(chunk) {
    this.buf += this.decoder.write(chunk);
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { this.pushLine(line); continue; }
      this.onEvent(ev);
    }
  }

  onEvent(ev) {
    this.lastActivity = Date.now(); // any stream event counts as liveness
    if (ev.type === 'system' && ev.subtype === 'init') {
      this.model = ev.model ?? this.model;
    } else if (ev.type === 'assistant') {
      const msg = ev.message;
      if (msg?.usage) {
        this.contextTokens =
          (msg.usage.input_tokens ?? 0) +
          (msg.usage.cache_read_input_tokens ?? 0) +
          (msg.usage.cache_creation_input_tokens ?? 0);
      }
      for (const block of msg?.content ?? []) {
        if (block.type === 'text' && block.text) {
          for (const l of block.text.split('\n')) this.pushLine(l);
          this.emit('text', block.text);
        } else if (block.type === 'tool_use') {
          this.pushLine(`[${block.name}] ${summarizeInput(block.input, this.cwd)}`);
          (this.toolUses ??= new Map()).set(block.id, { name: block.name, cmd: block.input?.command });
          if (this.toolUses.size > 50) this.toolUses.delete(this.toolUses.keys().next().value);
        }
      }
    } else if (ev.type === 'user') {
      // tool results come back as user turns; surface shell output
      for (const block of ev.message?.content ?? []) {
        if (block?.type !== 'tool_result') continue;
        const meta = this.toolUses?.get(block.tool_use_id);
        if (!meta || meta.name !== 'Bash') continue;
        const out = (typeof block.content === 'string'
          ? block.content
          : (block.content ?? []).map(c => c.text ?? '').join('\n')).trim();
        if (out) this.pushLine(`⇠ ${out.split('\n').slice(0, 2).join(' · ').slice(0, 160)}`);
        this.emit('shell', { cmd: meta.cmd ?? '', out });
      }
    } else if (ev.type === 'control_response' && this.modeRequests?.has(ev.response?.request_id)) {
      const mode = this.modeRequests.get(ev.response.request_id);
      this.modeRequests.delete(ev.response.request_id);
      if (ev.response.subtype === 'success') {
        this.effectiveMode = mode;
        if (mode === 'bypassPermissions') while (this.permRequests?.length) this.respondPermission(true);
      } else {
        this.pushLine(`[skylla] mode ${mode} refused: ${ev.response.error ?? 'unknown error'} (staying in ${this.effectiveMode})`);
      }
    } else if (ev.type === 'control_response' && this.modelRequests?.has(ev.response?.request_id)) {
      const model = this.modelRequests.get(ev.response.request_id);
      this.modelRequests.delete(ev.response.request_id);
      if (ev.response.subtype === 'success') {
        this.model = model;
        this.pushLine(`[skylla] now on ${model} (conversation kept)`);
      } else {
        this.pushLine(`[skylla] model switch refused: ${ev.response.error ?? 'unknown error'}`);
      }
    } else if (ev.type === 'control_request' && ev.request?.subtype === 'can_use_tool') {
      const req = { id: ev.request_id, tool: ev.request.tool_name, input: ev.request.input ?? {} };
      (this.permRequests ??= []).push(req);
      this.pushLine(`[skylla] PERMISSION NEEDED: [${req.tool}] ${summarizeInput(req.input, this.cwd)}`);
    } else if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
      this.emit('ratelimit', ev.rate_limit_info); // fresh plan usage, sent with every API call
    } else if (ev.type === 'result') {
      if (typeof ev.total_cost_usd === 'number') {
        // total_cost_usd is cumulative for the process, not per turn: add only the delta
        // after a reattach the first total is a baseline: earlier spend is already in this.cost
        if (this.procCostUnknown) { this.procCostUnknown = false; this.procCost = ev.total_cost_usd; }
        const delta = Math.max(0, ev.total_cost_usd - (this.procCost ?? 0));
        this.procCost = ev.total_cost_usd;
        this.cost += delta;
        this.generationCost += delta;
      }
      this.status = ev.is_error ? 'error' : 'idle'; // idle = session alive, awaiting next turn
      this.emit('result', ev);
      if (this.effortRestartPending && this.proc) this.restartForEffort();
    }
    this.emit('update');
  }

  pushLine(line) {
    this.lines.push(line);
    // deep buffer: snapshots only broadcast a small tail; the rest is served
    // on demand (/lines) when the user scrolls a tile to the top
    if (this.lines.length > 5000) this.lines.splice(0, this.lines.length - 5000);
  }

  // Answer the oldest pending can_use_tool prompt (wire shape verified against cli.js).
  respondPermission(allow) {
    const req = this.permRequests?.shift();
    if (!req || !this.canWrite) return;
    this.writeToClaude(JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: req.id,
        response: allow
          ? { behavior: 'allow', updatedInput: req.input }
          : { behavior: 'deny', message: 'Denied by the user in skylla.' },
      },
    }) + '\n');
    this.pushLine(`[skylla] ${allow ? 'allowed' : 'denied'}: [${req.tool}]`);
    this.emit('update');
  }

  // Rebuild panel lines from Claude's transcript (~/.claude/projects/<cwd>/<id>.jsonl),
  // in the same format the live stream produces. Only the tail is read.
  loadHistory(sessionId) {
    const file = join(homedir(), '.claude', 'projects', String(this.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
    if (!existsSync(file)) return;
    let text = '';
    try {
      const size = statSync(file).size;
      const len = Math.min(size, 4 * 1024 * 1024);
      const buf = Buffer.alloc(len);
      const fd = openSync(file, 'r');
      try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
      text = buf.toString('utf8');
      if (len < size) text = text.slice(text.indexOf('\n') + 1); // drop the partial first line
    } catch { return; }
    const tools = new Map();
    const out = [];
    let ctx = null;
    for (const line of text.split('\n')) {
      if (!line.startsWith('{')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      // restore the context meter from the last reply's usage (as onEvent does live)
      if (e.type === 'system' && e.subtype === 'compact_boundary') ctx = 0;
      if (e.type === 'assistant' && !e.isSidechain && e.message?.usage) {
        const u = e.message.usage;
        ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      }
      if ((e.type !== 'user' && e.type !== 'assistant') || e.isSidechain || e.isMeta) continue;
      const content = e.message?.content;
      // harness-internal user turns (<task-notification>, <system-reminder>, ...) aren't the user's words
      const internal = t => /^\s*<[a-z-]+>/.test(t);
      if (typeof content === 'string') { if (e.type === 'user' && !internal(content)) out.push(`> ${content}`); continue; }
      for (const b of content ?? []) {
        if (e.type === 'assistant' && b.type === 'text' && b.text) out.push(...b.text.split('\n'));
        else if (e.type === 'assistant' && b.type === 'tool_use') {
          out.push(`[${b.name}] ${summarizeInput(b.input, this.cwd)}`);
          tools.set(b.id, b.name);
        } else if (e.type === 'user' && b.type === 'text' && b.text && !internal(b.text)) out.push(`> ${b.text}`);
        else if (e.type === 'user' && b.type === 'tool_result' && /^(Bash|PowerShell)$/.test(tools.get(b.tool_use_id) ?? '')) {
          const r = (typeof b.content === 'string' ? b.content : (b.content ?? []).map(c => c.text ?? '').join('\n')).trim();
          if (r) out.push(`⇠ ${r.split('\n').slice(0, 2).join(' · ').slice(0, 160)}`);
        }
      }
    }
    if (ctx !== null && !this.contextTokens) this.contextTokens = ctx;
    if (!out.length) return;
    this.pushLine(`--- history · session ${sessionId.slice(0, 8)} ---`);
    for (const l of out.slice(-190)) this.pushLine(l);
  }

  // Effort is a launch flag, so changing it reopens the same session with
  // --resume (conversation kept). Mid-turn, it waits for the turn to finish.
  setEffort(level) {
    this.effort = level;
    if (!this.proc || !this.sessionIds.length) return;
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
    this.proc.kill();
  }

  // Switch model on the live session, keeping the whole conversation (CLI set_model).
  setModel(model) {
    if (!this.proc) { this.model = model; return; }
    const id = `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    (this.modelRequests ??= new Map()).set(id, model);
    this.writeToClaude(JSON.stringify({
      type: 'control_request', request_id: id, request: { subtype: 'set_model', model },
    }) + '\n');
  }

  // Switch permission mode on the live session; also used for the next launch.
  setPermissionMode(mode) {
    this.permissionMode = mode;
    if (!this.canWrite) return;
    const id = `mode-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    (this.modeRequests ??= new Map()).set(id, mode);
    this.writeToClaude(JSON.stringify({
      type: 'control_request', request_id: id, request: { subtype: 'set_permission_mode', mode },
    }) + '\n');
  }

  // Esc-equivalent: stop the current turn, session stays alive for the next prompt.
  interrupt() {
    if (!this.canWrite) return;
    this.writeToClaude(JSON.stringify({
      type: 'control_request',
      request_id: `int-${Date.now()}`,
      request: { subtype: 'interrupt' },
    }) + '\n');
    this.pushLine('[skylla] interrupt sent');
    this.emit('update');
  }

  kill() {
    if (this.proc) {
      this.status = 'killed';
      this.proc.kill();
    }
  }
}

// One readable line per tool call instead of a JSON dump.
function summarizeInput(input, cwd) {
  if (!input) return '';
  let s = input.command ?? input.file_path ?? input.notebook_path ?? input.pattern
       ?? input.url ?? input.query ?? input.description ?? input.prompt ?? '';
  if (!s) { // unknown tool: show its first field compactly
    const k = Object.keys(input)[0];
    if (k) s = `${k}: ${typeof input[k] === 'string' ? input[k] : JSON.stringify(input[k])}`;
  }
  s = String(s).replace(/\s+/g, ' ').trim();
  // project-relative paths read far better than C:\Users\...\project\...
  if (cwd && s.toLowerCase().startsWith(String(cwd).toLowerCase())) {
    s = s.slice(String(cwd).length).replace(/^[\\/]/, '');
  }
  return s.slice(0, 100);
}
