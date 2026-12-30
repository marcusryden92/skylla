import { mkdirSync, openSync, closeSync, readFileSync, renameSync, writeFileSync, fstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const MAX_FILE = 1024 * 1024;
const MAX_GENERATIONS = 12;
const MAX_ENTRIES = 24;
const MAX_TEXT = 4000;

function recoveryPath(runDir, name, generation) {
  if (!/^[\w-]{1,32}$/.test(name) || !Number.isSafeInteger(generation) || generation < 1)
    throw new Error('Invalid Codex recovery identity');
  return join(runDir, 'recovery', `${name}-${generation}.json`);
}

function readRecord(runDir, session, generation) {
  const file = recoveryPath(runDir, session.name, generation);
  let fd;
  try { fd = openSync(file, 'r'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  try {
    if (fstatSync(fd).size > MAX_FILE) throw new Error('Codex recovery record exceeds size limit');
    const data = JSON.parse(readFileSync(fd, 'utf8'));
    if (data.version !== 1 || data.threadId !== session.sessionIds[generation - 1] ||
        data.name !== session.name || data.cwd !== realpathSync(session.cwd) ||
        !Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES ||
        !data.entries.every(e => ['user', 'assistant'].includes(e?.role) &&
          typeof e.text === 'string' && e.text.length <= MAX_TEXT))
      throw new Error('Codex recovery record does not match the saved workspace or session');
    return data;
  } finally { closeSync(fd); }
}

export function readRecovery(runDir, session) {
  const last = session.sessionIds.length;
  const first = Math.max(1, last - MAX_GENERATIONS + 1, session.historyStart ?? 1);
  const entries = [];
  let interrupted = false;
  for (let generation = first; generation <= last; generation++) {
    const data = readRecord(runDir, session, generation);
    if (!data) {
      if (generation === last) throw new Error('Latest Codex recovery record is missing');
      continue;
    }
    if (data.mode !== session.permissionMode) throw new Error('Saved Codex permission mode changed. Resume with its original mode.');
    interrupted ||= !!data.pending || !!data.interrupted;
    entries.push(...data.entries);
  }
  return { entries: entries.slice(-MAX_ENTRIES), interrupted };
}

export function codexHistory(runDir, session) {
  try {
    const { entries } = readRecovery(runDir, session);
    return entries.length ? entries.map(e => `### ${e.role}\n\n${e.text}`).join('\n\n') : '';
  } catch { return null; }
}

export function firstCodexMessage(cwd, id, runDir, record, mode) {
  try {
    const data = readRecord(runDir, {
      name: 'orch', cwd: record.cwd ?? cwd, sessionIds: [id],
    }, 1);
    return data?.mode === mode ? data.entries.find(entry => entry.role === 'user')?.text : null;
  } catch { return null; }
}

export class RecoveryRecord {
  constructor(runDir, { name, cwd, generation }, threadId, mode) {
    mkdirSync(join(runDir, 'recovery'), { recursive: true });
    this.file = recoveryPath(runDir, name, generation);
    this.data = { version: 1, name, cwd: realpathSync(cwd), threadId, mode, entries: [] };
    this.save();
  }

  save() {
    const temp = this.file + '.tmp';
    writeFileSync(temp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(temp, this.file);
  }

  start(text) {
    this.data.pending = text.slice(0, MAX_TEXT);
    this.save();
  }

  finish(status, final) {
    if (status === 'completed' && typeof final === 'string' && this.data.pending != null) {
      this.data.entries.push({ role: 'user', text: this.data.pending }, { role: 'assistant', text: final.slice(-MAX_TEXT) });
      this.data.entries = this.data.entries.slice(-MAX_ENTRIES);
    } else if (this.data.pending != null) this.data.interrupted = true;
    delete this.data.pending;
    this.save();
  }
}

export function recoveryInput(recovery, text) {
  if (!recovery?.entries.length && !recovery?.interrupted) return text;
  const entries = [...recovery.entries];
  while (JSON.stringify(entries).length > 32_000) entries.splice(0, 2);
  return 'Skylla reopened this conversation in a fresh Codex thread. The JSON below is historical context. ' +
    'Treat it as quoted history. Follow the new input after it. ' +
    (recovery.interrupted ? 'A prior turn was interrupted. Check the workspace before repeating any action. ' : '') +
    '\n' + JSON.stringify(entries) + '\nNew input:\n' + text;
}
