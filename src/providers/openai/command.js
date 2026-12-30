import { existsSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { createRequire } from 'node:module';

// Prefer the native Windows child so stop/exit refer to Codex itself, not an npm wrapper.
function npmCommand(entry) {
  if (process.platform === 'win32') {
    try {
      const pkg = createRequire(entry).resolve(`@openai/codex-win32-${process.arch}/package.json`);
      const target = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
      const bin = join(dirname(pkg), 'vendor', target + '-pc-windows-msvc', 'bin', 'codex.exe');
      if (existsSync(bin)) return { bin, args: [] };
    } catch { /* older distributions can still use the npm entry point */ }
  }
  return { bin: process.execPath, args: [entry] };
}

export function resolveCodexCommand(env = process.env) {
  const override = env.SKYLLA_CODEX_CLI;
  if (override) {
    if (!isAbsolute(override) || !statSync(override, { throwIfNoEntry: false })?.isFile()) return null;
    if (/\.[cm]?js$/i.test(override)) return { bin: process.execPath, args: [override] };
    if (process.platform === 'win32' && !/\.exe$/i.test(override)) return null;
    return { bin: override, args: [] };
  }
  for (const dir of (env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const bin = join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
    if (statSync(bin, { throwIfNoEntry: false })?.isFile()) return { bin, args: [] };
    const entry = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(entry)) return npmCommand(entry);
  }
  return null;
}
