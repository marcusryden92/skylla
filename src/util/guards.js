// Mechanical guards for workers: destructive git ops are denied in code, not prompts.
// The file is passed to each worker's claude process with --settings.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeGuards(runDir) {
  const file = join(runDir, 'guards.json');
  writeFileSync(file, JSON.stringify({
    permissions: {
      deny: [
        'Bash(git push --force*)', 'Bash(git push -f*)',
        'Bash(git reset --hard*)', 'Bash(git clean -f*)',
        'Bash(git branch -D*)', 'Bash(git checkout -- .*)',
      ],
    },
  }));
  return file;
}
