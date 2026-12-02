// Small process and file helpers shared by the engine and the worker transport.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// signal 0 only tests for existence; EPERM means it exists but isn't ours
export const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// parsed JSON, or null when the file is missing or unreadable
export const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// cmd.exe cuts arguments at the first newline, so a multi-line system prompt
// goes in a temp file and is passed by path. Returns the file.
export function writePromptFile(name, text) {
  const dir = join(tmpdir(), 'skylla-prompts');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}-${process.pid}.md`);
  writeFileSync(file, text);
  return file;
}
