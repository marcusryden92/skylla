// Isolated Codex threads have no native tools. Skylla handles only these operations.
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

function tool(name, description, fields) {
  return {
    type: 'function', name, description,
    inputSchema: {
      type: 'object', additionalProperties: false, required: Object.keys(fields),
      properties: Object.fromEntries(Object.entries(fields).map(([k, description]) => [k, { type: 'string', description }])),
    },
  };
}

const path = 'Relative path in the assigned workspace';
export const workspaceTools = [
  tool('skylla_list', 'List a workspace directory. Use . for its root.', { path }),
  tool('skylla_read', 'Read a UTF-8 workspace file up to 256 KiB.', { path }),
  tool('skylla_edit', 'Replace one exact match in a text file or create a new file in an existing directory.', {
    path, before: 'Unique text to replace, or empty only for new files', after: 'New text',
  }),
  tool('skylla_ask', 'Ask the user a question. Never request secrets.', { question: 'Question to display' }),
  tool('skylla_handoff', 'Submit the current session handoff when Skylla has requested one.', { content: 'Handoff text' }),
];

const limit = 256 * 1024;
const invalid = () => { throw new Error('Workspace operation refused'); };
const protectedName = part => /^(?:\.git|\.skylla|\.codex|\.claude|\.ssh|\.env(?:\..*)?|\.npmrc|\.netrc|\.aws|\.gnupg|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(part);

function locate(cwd, path, directory = false) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || /[:\x00-\x1f]/.test(path)) invalid();
  const root = realpathSync(cwd);
  if (directory && path === '.') return root;
  let current = root;
  for (const part of path.split(/[\\/]/)) {
    if (!part || /[. ]$/.test(part) || protectedName(part)) invalid();
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))) invalid();
    if (stat) {
      // Check the resolved spelling too (Windows short names and junctions).
      const actual = relative(root, realpathSync(current));
      if (isAbsolute(actual) || actual.split(sep).some(p => p === '..' || protectedName(p))) invalid();
    }
  }
  return current;
}

function readText(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > limit) invalid();
  const data = readFileSync(file);
  if (data.includes(0)) invalid();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
}

export function inspectWorkspace(cwd, name, args) {
  if (name === 'skylla_list')
    return readdirSync(locate(cwd, args.path, true), { withFileTypes: true })
      .filter(e => !protectedName(e.name) && !e.isSymbolicLink()).slice(0, 500)
      .map(e => e.name + (e.isDirectory() ? '/' : '')).join('\n');
  if (name === 'skylla_read') return readText(locate(cwd, args.path));
  invalid();
}

// Prepare without mutating. Re-check the target and preimage at the time of approval.
export function prepareEdit(cwd, { path, before, after }) {
  if (typeof before !== 'string' || typeof after !== 'string' || after.includes('\0')) invalid();
  const file = locate(cwd, path);
  const old = before ? readText(file) : '';
  if (!before && lstatSync(file, { throwIfNoEntry: false })) invalid();
  const pos = old.indexOf(before);
  if (pos < 0 || old.lastIndexOf(before) !== pos) invalid();
  const next = old.slice(0, pos) + after + old.slice(pos + before.length);
  if (Buffer.byteLength(next) > limit) invalid();
  return () => {
    if (file !== locate(cwd, path) || (before && old !== readText(file))) invalid();
    writeFileSync(file, next, { flag: before ? 'w' : 'wx' });
  };
}
