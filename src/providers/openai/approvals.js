import { randomUUID } from 'node:crypto';
import { inspectWorkspace, prepareEdit } from './workspace.js';

const dynamic = 'item/tool/call';
const question = 'item/tool/requestUserInput';
const answer = (text, success = true) => ({
  result: { success, contentItems: [{ type: 'inputText', text }] },
});

function denied(method) {
  switch (method) {
    case 'item/fileChange/requestApproval':
    case 'item/commandExecution/requestApproval': return { result: { decision: 'decline' } };
    case 'item/permissions/requestApproval': return { result: { permissions: {}, scope: 'turn' } };
    case question: return { result: { answers: {} } };
    case dynamic: return answer('Request declined or unavailable in this workspace.', false);
    default: return { error: { code: -32601, message: 'Unsupported request' } };
  }
}

// RPC IDs are local to a connection. Cards get fresh IDs even when two workers,
// or successive generations, receive the same provider request number.
export class CodexApprovals {
  constructor(session) {
    this.session = session;
    this.queue = [];
    this.running = new Map();
  }

  update(line) {
    if (line) this.session.emit('line', '[skylla] ' + line);
    this.session.emit('update');
  }

  request({ id, method, params: p }) {
    const s = this.session;
    if (this.queue.some(r => r.rpcId === id) || this.running.has(id)) return;
    const reject = () => {
      s.client.write({ id, ...denied(method) });
      this.update('Codex request refused by session policy');
    };
    const itemId = method === dynamic ? p?.callId : p?.itemId;
    if (!itemId || !s.turn?.id || s.turn.cancel || s.turn.compact ||
        p.threadId !== s.threadId || p.turnId !== s.turn.id) return reject();
    const req = {
      id: randomUUID(), rpcId: id, method, threadId: p.threadId, turnId: p.turnId,
      itemId, generation: s.options.generation,
    };
    if (method === question || (method === dynamic && p.tool === 'skylla_ask')) {
      const qs = method === question ? p.questions : [{ id: 'answer', question: p.arguments?.question }];
      if (!Array.isArray(qs) || !qs.length || qs.some(q => !q?.id || q.isSecret || typeof q.question !== 'string' || !q.question) ||
          new Set(qs.map(q => q.id)).size !== qs.length) return reject();
      req.tool = 'AskUserQuestion';
      req.input = { questions: qs.map(({ id, header, question, options }) => ({ id, header, question, options })) };
      req.detail = qs.map(q => q.question).join(' / ');
    } else if (method === dynamic && p.tool === 'skylla_handoff') {
      try {
        if (!s.turn.handoff || !s.options.writeHandoff?.(p.arguments?.content)) return reject();
        s.client.write({ id, ...answer('Handoff saved') });
        return;
      } catch { return reject(); }
    } else if (method === dynamic && p.tool === 'skylla_run') {
      const command = p.arguments?.command;
      if (s.effectiveMode !== 'bypassPermissions' || s.turn.handoff ||
          !Array.isArray(command) || !command.length || command.length > 512 ||
          command.some(a => typeof a !== 'string' || a.includes('\0')) ||
          !command[0].trim() || JSON.stringify(command).length > 32000) return reject();
      s.turn.commandIds ??= new Set();
      if (s.turn.commandIds.has(itemId)) return reject();
      s.turn.commandIds.add(itemId);
      return this.run(req, command).catch(err => s.fail(err));
    } else if (method === dynamic && p.tool === 'skylla_edit') {
      try { req.apply = prepareEdit(s.options.cwd, p.arguments); } catch { return reject(); }
      req.tool = 'Edit';
      const { path, before, after } = p.arguments;
      const preview = value => JSON.stringify(value.slice(0, 160)) + (value.length > 160 ? '…' : '');
      req.detail = before ? `${path} · replace ${preview(before)} with ${preview(after)}` : `create ${path} · ${preview(after)}`;
      req.input = { file_path: path };
      if (s.effectiveMode === 'acceptEdits' || s.effectiveMode === 'bypassPermissions') {
        try { req.apply(); } catch { return reject(); }
        s.client.write({ id, ...answer('Edit applied') });
        return this.update('Edited ' + path);
      }
      if (s.effectiveMode !== 'manual') return reject();
    } else if (method === dynamic && ['skylla_list', 'skylla_read'].includes(p.tool)) {
      let text;
      try { text = inspectWorkspace(s.options.cwd, p.tool, p.arguments); } catch { return reject(); }
      s.client.write({ id, ...answer(text) });
      return this.update('Read ' + p.arguments.path);
    } else {
      // No native commands, file grants, network exemptions or extra permissions.
      return reject();
    }
    this.queue.push(req);
    this.update(req.tool === 'Edit' ? `Edit ${req.detail} · /allow or /deny` : `${req.detail} · /answer <text> or /deny`);
  }

  async run(req, command) {
    const s = this.session;
    const { id: processId, rpcId } = req;
    this.running.set(rpcId, req);
    const cmd = command.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ');
    this.update('[Shell] ' + cmd.slice(0, 300));
    const timeoutMs = 300_000;
    let output, success = false;
    try {
      const result = await s.client.request('command/exec', {
        processId, command, cwd: s.options.cwd, timeoutMs, outputBytesCap: 32768,
        sandboxPolicy: { type: 'dangerFullAccess' },
      }, timeoutMs + 10000);
      if (!Number.isInteger(result?.exitCode) || typeof result.stdout !== 'string' || typeof result.stderr !== 'string')
        throw new Error('Invalid command result');
      success = result.exitCode === 0;
      output = `Exit ${result.exitCode}\n${result.stdout.slice(0, 32768)}` +
        (result.stderr ? '\nstderr:\n' + result.stderr.slice(0, 32768) : '');
    } catch {
      if (this.running.get(rpcId) !== req) return;
      this.terminate(req);
      output = 'Codex command failed or timed out. Check the executable, working directory and CLI policy before retrying.';
    }
    if (this.running.get(rpcId) !== req) return;
    this.running.delete(rpcId);
    if (s.stopping || s.turn?.id !== req.turnId || s.turn.cancel) return;
    s.client.write({ id: rpcId, ...answer(output, success) });
    s.emit('shell', { cmd, out: output });
    this.update(output.split('\n')[0]);
  }

  terminate(req) {
    this.session.client.request('command/exec/terminate', { processId: req.id }).catch(() => {});
  }

  resolve(id) {
    const req = this.running.get(id);
    if (req) { this.running.delete(id); this.terminate(req); }
    const i = this.queue.findIndex(r => r.rpcId === id);
    if (i !== -1) { this.queue.splice(i, 1); this.update(); }
  }

  clear(reply = false) {
    for (const req of this.running.values()) {
      this.terminate(req);
      if (reply) this.session.client.write({ id: req.rpcId, ...denied(req.method) });
    }
    this.running.clear();
    const pending = this.queue.splice(0);
    if (reply) for (const r of pending) this.session.client.write({ id: r.rpcId, ...denied(r.method) });
    if (pending.length) this.update();
  }

  respond(allow, answers, id) {
    const s = this.session;
    const r = this.queue[0];
    if (!r || r.id !== id || r.threadId !== s.threadId || r.turnId !== s.turn?.id ||
        r.generation !== s.options.generation || s.turn.cancel) return false;
    let response = denied(r.method);
    if (allow && r.tool === 'AskUserQuestion') {
      const qs = r.input.questions;
      if (!qs.every(q => answers && Object.hasOwn(answers, q.id) && typeof answers[q.id] === 'string' && answers[q.id].trim())) {
        this.update('Answer each question with /answer or skip with /deny');
        return false;
      }
      response = r.method === dynamic ? answer(answers.answer)
        : { result: { answers: Object.fromEntries(qs.map(q => [q.id, { answers: [answers[q.id]] }])) } };
    } else if (allow && r.apply) {
      try { r.apply(); response = answer('Edit applied'); }
      catch { allow = false; this.update('Edit target unavailable or changed. Denied.'); }
    }
    this.queue.shift();
    s.client.write({ id: r.rpcId, ...response });
    this.update(allow ? 'Request answered' : 'Request declined');
    return true;
  }
}
