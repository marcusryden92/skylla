import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { ProcessTransport } from '../transport.js';
import { resolveClaudeCommand } from '../../claude-bin.js';
import { writePromptFile } from '../../util/sys.js';
import { usageTokens, toolResultText, shellPreview, summarizeInput, questionLines, askQuestions } from '../../util/stream.js';

// Claude Code's plan mode is an interactive-terminal feature: entering it overrides the
// session's permission mode (bypass included), so every edit after it prompts, and
// ExitPlanMode always waits on a human. skylla has its own @@PLAN gate instead.
const ALWAYS_DISALLOWED = ['EnterPlanMode', 'ExitPlanMode'];

export class ClaudeSession extends EventEmitter {
  constructor(options) {
    super();
    const { name, model, cwd, permissionMode, systemPrompt, effort, settingsFile, disallowedTools } = options;
    Object.assign(this, { name, model, cwd, permissionMode, systemPrompt, effort, settingsFile, disallowedTools });
    this.transport = new ProcessTransport(options);
    this.transport.on('data', chunk => this.onData(chunk));
    this.transport.on('diagnostic', line => { this.pushLine(line); this.emit('update'); });
    this.transport.on('exit', event => this.emit('exit', event));
    this.buf = '';
    this.decoder = new StringDecoder('utf8');
    this.permRequests = [];
    this.procCost = 0;
  }

  get pid() { return this.transport.proc?.pid; }
  get hostPid() { return this.transport.link?.hostPid; }
  get canWrite() { return this.transport.canWrite; }
  pushLine(line) { this.emit('line', line); }
  kill() { this.transport.kill(); }

  open({ id, meta, cleared }) {
    if (meta) {
      this.procCostUnknown = true;
      this.effectiveMode = this.permissionMode;
      this.transport.attach(meta);
    } else {
      // A fresh idle CLI has no transcript until the first prompt.
      const resume = !!id && !cleared;
      id ??= randomUUID();
      this.launch([resume ? '--resume' : '--session-id', id]);
      this.effectiveMode = 'acceptEdits';
      if (this.permissionMode !== 'acceptEdits') this.setPermissionMode(this.permissionMode);
    }
    this.emit('ready', id);
  }

  launch(sessionArgs) {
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
    args.push('--disallowedTools', [...new Set([...this.disallowedTools, ...ALWAYS_DISALLOWED])].join(','));
    if (this.settingsFile) args.push('--settings', this.settingsFile); // mechanical guards (deny rules)

    const env = { ...process.env };
    delete env.CLAUDECODE; // allow spawning workers even when skylla itself was started from inside a Claude Code session

    const cli = resolveClaudeCommand();
    if (cli) {
      if (this.systemPrompt) args.push('--append-system-prompt', this.systemPrompt);
      return this.transport.launch({ bin: cli.cmd, args: [...cli.pre, ...args], env });
    }
    // The host performs its own shell fallback. Never pass a multiline prompt through cmd.exe.
    if (this.systemPrompt) args.push('--append-system-prompt-file', writePromptFile(this.name, this.systemPrompt));
    const shell = this.transport.direct;
    this.transport.launch({ bin: 'claude', args: shell ? args.map(a => `"${String(a).replace(/"/g, '""')}"`) : args, env, shell });
  }

  send(text) {
    const msg = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
    this.transport.write(JSON.stringify(msg) + '\n');
  }

  compact(focus) {
    this.compacting = true;
    this.sawBoundary = false;
    this.send(focus ? '/compact ' + focus : '/compact');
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
    this.emit('activity'); // any stream event counts as liveness
    if (ev.type === 'system' && ev.subtype === 'init') {
      this.model = ev.model ?? this.model;
    } else if (ev.type === 'system' && ev.subtype === 'compact_boundary') {
      this.sawBoundary = true;
      this.emit('compacted');
    } else if (ev.type === 'assistant') {
      const msg = ev.message;
      if (msg?.usage) this.emit('context', usageTokens(msg.usage));
      for (const block of msg?.content ?? []) {
        if (block.type === 'text' && block.text) {
          for (const l of block.text.split('\n')) this.pushLine(l);
          if (!this.compacting) this.emit('text', block.text);
        } else if (block.type === 'tool_use') {
          if (block.name === 'AskUserQuestion') for (const l of questionLines(block.input)) this.pushLine(l);
          else this.pushLine(`[${block.name}] ${summarizeInput(block.input, this.cwd)}`);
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
        const out = toolResultText(block);
        if (out) this.pushLine(shellPreview(out));
        this.emit('shell', { cmd: meta.cmd ?? '', out });
      }
    } else if (ev.type === 'control_response' && this.modeRequests?.has(ev.response?.request_id)) {
      const mode = this.modeRequests.get(ev.response.request_id);
      this.modeRequests.delete(ev.response.request_id);
      if (ev.response.subtype === 'success') {
        this.effectiveMode = mode;
        if (mode === 'bypassPermissions' && this.permRequests?.length) {
          // flush queued tool prompts; questions still need the user's answer
          const keep = [];
          for (const r of this.permRequests) {
            if (r.tool === 'AskUserQuestion') keep.push(r);
            else { this.replyPermission(r, true); this.pushLine(`[skylla] bypass: auto-allowed [${r.tool}]`); }
          }
          this.permRequests = keep;
        }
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
      if (req.tool === 'AskUserQuestion') {
        (this.permRequests ??= []).push(req);
        this.pushLine(`[skylla] QUESTION for you: pick an option on this tile, or type /answer <text> (/deny skips)`);
      } else if (this.effectiveMode === 'bypassPermissions') {
        // the CLI still asks for a few things in bypass (its own safety checks); the user
        // chose bypass for this session, so answer for them and leave a visible trace.
        // skylla's deny rules are evaluated before this point and still block.
        this.replyPermission(req, true);
        this.pushLine(`[skylla] bypass: auto-allowed [${req.tool}] ${summarizeInput(req.input, this.cwd)}`);
      } else {
        (this.permRequests ??= []).push(req);
        this.pushLine(`[skylla] PERMISSION NEEDED: [${req.tool}] ${summarizeInput(req.input, this.cwd)}`);
      }
    } else if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
      this.emit('ratelimit', ev.rate_limit_info); // fresh plan usage, sent with every API call
    } else if (ev.type === 'result') {
      if (typeof ev.total_cost_usd === 'number') {
        // total_cost_usd is cumulative for the process, not per turn: add only the delta
        // after a reattach the first total is a baseline: the worker already includes earlier spend
        if (this.procCostUnknown) { this.procCostUnknown = false; this.procCost = ev.total_cost_usd; }
        const delta = Math.max(0, ev.total_cost_usd - (this.procCost ?? 0));
        this.procCost = ev.total_cost_usd;
        this.emit('usage', { costDelta: delta });
      }
      const compact = !!this.compacting;
      this.compacting = false;
      if (compact && !this.sawBoundary)
        this.pushLine('[skylla] context unchanged · ' + (ev.result || 'Claude did not confirm compaction'));
      this.emit('result', { failed: !!ev.is_error, compact });
    }
    this.emit('update');
  }

  // Answer the oldest pending can_use_tool prompt (wire shape verified against cli.js).
  // An AskUserQuestion is answered with answers ({ [question text]: label(s) }); a bare
  // allow would hand the model an empty answer, so it's refused with a hint instead.
  respondPermission(allow, answers, id) {
    const req = this.permRequests?.[0];
    if (!req || !this.canWrite || (id != null && req.id !== id)) return false;
    const isQ = req.tool === 'AskUserQuestion';
    if (isQ && allow && !answers) {
      this.pushLine('[skylla] this is a question: pick an option on the tile or /answer <text> (/deny skips it)');
      this.emit('update');
      return;
    }
    this.permRequests.shift();
    this.replyPermission(req, allow, answers);
    if (isQ && allow) for (const [q, a] of Object.entries(answers)) this.pushLine(`[skylla] answered: ${q.slice(0, 80)} -> ${a}`);
    else this.pushLine(`[skylla] ${allow ? 'allowed' : isQ ? 'skipped question' : 'denied'}: [${req.tool}]`);
    this.emit('update');
    return true;
  }

  // "/answer <text>": the same free-text reply to every question in the pending ask
  answerAll(text) {
    const req = this.permRequests?.[0];
    if (req?.tool !== 'AskUserQuestion') return false;
    const answers = {};
    for (const q of askQuestions(req.input)) answers[q.question] = text;
    this.respondPermission(true, answers);
    return true;
  }

  replyPermission(req, allow, answers) {
    if (!this.canWrite) return;
    const isQ = req.tool === 'AskUserQuestion';
    this.transport.write(JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: req.id,
        response: allow
          ? { behavior: 'allow', updatedInput: answers ? { ...req.input, answers } : req.input }
          : { behavior: 'deny', message: isQ
            ? 'The user skipped this question. Proceed with your best judgment, or ask again in plain text if you are truly blocked.'
            : 'Denied by the user in skylla.' },
      },
    }) + '\n');
  }

  // Switch model on the live session, keeping the whole conversation (CLI set_model).
  setModel(model) {
    const id = `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    (this.modelRequests ??= new Map()).set(id, model);
    this.transport.write(JSON.stringify({
      type: 'control_request', request_id: id, request: { subtype: 'set_model', model },
    }) + '\n');
  }

  // Switch permission mode on the live session; also used for the next launch.
  setPermissionMode(mode) {
    this.permissionMode = mode;
    if (!this.canWrite) return;
    const id = `mode-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    (this.modeRequests ??= new Map()).set(id, mode);
    this.transport.write(JSON.stringify({
      type: 'control_request', request_id: id, request: { subtype: 'set_permission_mode', mode },
    }) + '\n');
  }

  // Esc-equivalent: stop the current turn, session stays alive for the next prompt.
  interrupt() {
    if (!this.canWrite) return;
    this.transport.write(JSON.stringify({
      type: 'control_request',
      request_id: `int-${Date.now()}`,
      request: { subtype: 'interrupt' },
    }) + '\n');
    this.pushLine('[skylla] interrupt sent');
    this.emit('update');
  }
}
