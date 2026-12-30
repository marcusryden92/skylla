import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { getProvider } from '../providers/index.js';

const pending = new Map();
const failed = new Set();
const checks = new Map();

function readStatus(provider, auth, command) {
  if (checks.has(provider)) return checks.get(provider);
  const check = new Promise(resolve => {
    execFile(command.bin, [...command.args, ...auth.statusArgs], {
      cwd: homedir(), timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error && error.code !== 1) return resolve('unknown');
      resolve(auth.status(stdout, stderr));
    });
  }).finally(() => checks.delete(provider));
  checks.set(provider, check);
  return check;
}

export async function providerAuth(provider, { start = false } = {}) {
  const result = status => ({ provider, status });
  const { auth } = getProvider(provider);
  if (provider === 'openai' && process.env.SKYLLA_DISABLE_OPENAI === '1') return result('paused');
  const command = auth?.command();
  if (!command) return result('missing');
  if (pending.has(provider)) return result('pending');
  const status = await readStatus(provider, auth, command);
  if (pending.has(provider)) return result('pending');
  if (status === 'signed-in') {
    failed.delete(provider);
    return result(status);
  }
  if (!start) return result(failed.has(provider) ? 'failed' : status);

  // The provider CLI owns the browser callback and its local credential store.
  // Status checks and login run from the user profile, outside project settings.
  const child = spawn(command.bin, [...command.args, ...auth.loginArgs], {
    cwd: homedir(), windowsHide: true, stdio: 'ignore',
  });
  pending.set(provider, child);
  failed.delete(provider);
  const timeout = setTimeout(() => child.kill(), 10 * 60 * 1000);
  timeout.unref();
  child.unref();
  child.on('error', () => { /* The close event records failed launches. */ });
  child.once('close', code => {
    clearTimeout(timeout);
    pending.delete(provider);
    if (code !== 0) failed.add(provider);
  });
  return result('pending');
}

process.on('exit', () => {
  for (const child of pending.values()) child.kill();
});
