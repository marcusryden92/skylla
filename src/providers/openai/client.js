import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { ProcessTransport } from '../transport.js';
import { policyArgs } from './policy.js';
import { resolveCodexCommand } from './command.js';
import { trackCodexChild } from './owner.js';

const MAX_LINE = 8 * 1024 * 1024;

// One stdio connection. Request IDs in the two directions are independent.
export class CodexClient extends EventEmitter {
  constructor({ cwd, runDir, timeout = 30_000 }) {
    super();
    this.transport = new ProcessTransport({ direct: true, cwd });
    this.timeout = timeout;
    this.runDir = runDir;
    this.decoder = new StringDecoder('utf8');
    this.buffer = '';
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.transport.on('data', data => this.consume(data));
    // stderr can contain command output, config and account data. Never relay it.
    this.transport.on('exit', event => {
      this.close(new Error('Codex exited during a request'));
      this.emit('exit', event);
    });
  }

  get pid() { return this.transport.proc?.pid; }

  async connect() {
    const command = resolveCodexCommand();
    if (!command) throw new Error('Install Codex CLI or set SKYLLA_CODEX_CLI to its absolute executable path.');
    this.transport.launch({
      bin: command.bin, args: [...command.args, 'app-server', '--forced-login-method', 'chatgpt', ...policyArgs],
      env: process.env,
    });
    if (this.runDir) trackCodexChild(this.runDir, this);
    const hello = await this.request('initialize', {
      clientInfo: { name: 'skylla', title: 'Skylla', version: '0.1.0' },
      capabilities: { experimentalApi: true }, // isolatedDynamicTools must be explicitly confirmed
    });
    if (!hello?.userAgent) throw new Error('Incompatible Codex app-server. Check your CLI version.');
    this.write({ method: 'initialized', params: {} });
    const auth = await this.request('account/read', { refreshToken: false });
    if (auth?.account?.type !== 'chatgpt')
      throw new Error('Sign in with ChatGPT using codex login, then retry.');
    const models = [];
    let cursor = null;
    const seen = new Set();
    do {
      if (seen.has(cursor) || seen.size >= 100) throw new Error('Invalid Codex model pagination');
      seen.add(cursor);
      const page = await this.request('model/list', { cursor, modelProvider: 'openai' });
      if (!Array.isArray(page?.data)) throw new Error('Invalid Codex model catalog');
      for (const m of page.data) {
        if (m.hidden || typeof m.model !== 'string' || !/^[a-z\d.[\]_-]{1,80}$/i.test(m.model)) continue;
        models.push({
          id: m.model, label: typeof m.displayName === 'string' ? m.displayName.slice(0, 100) : m.model,
          isDefault: !!m.isDefault,
          efforts: (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
            .flatMap(o => typeof o?.reasoningEffort === 'string' && /^[a-z\d_-]{1,24}$/i.test(o.reasoningEffort) ? [o.reasoningEffort] : []),
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return models;
  }

  write(message) {
    if (this.closed || !this.transport.canWrite) throw new Error('Codex connection closed');
    this.transport.write(JSON.stringify(message) + '\n');
  }

  request(method, params, timeout = this.timeout) {
    return new Promise((resolve, reject) => {
      if (this.pending.size >= 32) return reject(new Error('Too many pending Codex requests'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out. Check session state before retrying.`));
      }, timeout);
      this.pending.set(id, { method, resolve, reject, timer });
      try { this.write({ id, method, params }); }
      catch (err) { clearTimeout(timer); this.pending.delete(id); reject(err); }
    });
  }

  consume(chunk) {
    this.buffer += this.decoder.write(chunk);
    while (!this.closed) {
      const end = this.buffer.indexOf('\n');
      if ((end < 0 ? this.buffer.length : end) > MAX_LINE)
        return this.emit('failure', new Error('Codex message too large'));
      if (end < 0) break;
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { /* handled below */ }
      if (!message || typeof message !== 'object' || Array.isArray(message))
        return this.emit('failure', new Error('Malformed Codex app-server message'));
      if (typeof message.method === 'string') {
        this.emit(message.id == null ? 'notification' : 'request', message);
        continue;
      }
      const pending = this.pending.get(message.id);
      if (!pending) continue; // late or repeated response
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error || !Object.hasOwn(message, 'result')) {
        const code = Number.isInteger(message.error?.code) ? message.error.code : 'invalid response';
        pending.reject(new Error(`Codex ${pending.method} failed (${code}). Check your CLI version and configuration.`));
      } else pending.resolve(message.result);
    }
  }

  close(err = new Error('Codex connection closed')) {
    if (this.closed) return;
    this.closed = true;
    for (const { timer, reject } of this.pending.values()) { clearTimeout(timer); reject(err); }
    this.pending.clear();
    this.transport.kill();
  }
}
