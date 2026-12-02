// Git operations skylla runs itself: worktrees for isolated workers, the
// dashboard's diff / merge / discard buttons, and the history tile.
import { execFile, execFileSync } from 'node:child_process';
import { join } from 'node:path';

export const git = (cwd, args) =>
  execFileSync('git', args, { cwd, stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 }).toString();

// a worktree worker lives at .skylla/trees/<name> on branch skylla/<name>
export const treeDir = (cwd, name) => join(cwd, '.skylla', 'trees', name);
export const branchOf = name => `skylla/${name}`;

const errText = e => String(e.stderr ?? e.message);

// Create the worker's worktree + branch; returns the worktree path. Throws on failure.
export function addWorktree(cwd, name) {
  const tree = treeDir(cwd, name);
  git(cwd, ['worktree', 'add', tree, '-b', branchOf(name)]);
  return tree;
}

// What the worker's branch changed relative to the current branch.
export function branchDiff(cwd, name) {
  try {
    const base = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    return { ok: true, text: git(cwd, ['diff', `${base}...${branchOf(name)}`]) || '(no changes on branch)' };
  } catch (e) { return { ok: false, text: errText(e) }; }
}

// Merge the worker's branch into the main working tree; a conflict is aborted.
export function mergeBranch(cwd, name) {
  try {
    return { ok: true, text: git(cwd, ['merge', '--no-edit', branchOf(name)]) || 'merged' };
  } catch (e) {
    try { git(cwd, ['merge', '--abort']); } catch { /* nothing to abort */ }
    return { ok: false, text: 'merge conflicted - aborted:\n' + String(e.stdout ?? '') + errText(e) };
  }
}

// Throw away the worker's worktree and branch.
export function discardBranch(cwd, name) {
  try {
    git(cwd, ['worktree', 'remove', '--force', treeDir(cwd, name)]);
    git(cwd, ['branch', '-D', branchOf(name)]);
    return { ok: true, text: 'worktree and branch discarded' };
  } catch (e) { return { ok: false, text: errText(e) }; }
}

// Read-only history for the ::git tile; async so a huge repo can't stall the loop.
// \x1f separators let the client colorize hash/refs/subject without parsing git's graph art
export function gitGraph(cwd, cb) {
  execFile('git',
    ['log', '--graph', '--all', '--color=always', '-n', '80', '--date=relative', '--pretty=format:%x1f%h%x1f%d%x1f%s%x1f%an, %ad'],
    { cwd, windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
    (err, stdout, stderr) => cb(err
      ? { ok: false, text: (String(stderr ?? '').trim() || err.message).slice(0, 300) }
      : { ok: true, log: String(stdout) }));
}
