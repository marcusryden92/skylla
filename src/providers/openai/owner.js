import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { pidAlive } from '../../util/sys.js';

const childrenDir = runDir => join(runDir, 'recovery', 'children');

export async function claimCodexRun(runDir) {
  mkdirSync(childrenDir(runDir), { recursive: true });
  const path = realpathSync(runDir);
  const key = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex');
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\skylla-codex-' + key
    : process.platform === 'linux' ? '\0skylla-codex-' + key
    : { host: '127.0.0.1', port: 49152 + parseInt(key.slice(0, 4), 16) % 16384, exclusive: true };
  const lease = createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => {
      lease.once('error', reject);
      lease.listen(address, resolve);
    });
  } catch {
    throw new Error('Cannot claim this Codex run. Close the other window or retry when its sessions have exited.');
  }
  lease.unref();
  try {
    for (const file of readdirSync(childrenDir(runDir))) {
      if (!/^\d+\.pid$/.test(file)) continue;
      const marker = join(childrenDir(runDir), file);
      const pid = Number(readFileSync(marker, 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0 && pidAlive(pid))
        throw new Error(`Prior Codex child PID ${pid} is still present. Verify it has exited before resuming.`);
      unlinkSync(marker);
    }
  } catch (error) {
    lease.close();
    throw error;
  }
  return lease;
}

const children = new Set();
function cleanup() { for (const client of children) client.close(); }

export function trackCodexChild(runDir, client) {
  if (!client.pid) return;
  if (!children.size) process.once('exit', cleanup);
  children.add(client);
  const dir = childrenDir(runDir);
  const marker = join(dir, client.pid + '.pid');
  let written = false;
  client.once('exit', () => {
    children.delete(client);
    if (!children.size) process.removeListener('exit', cleanup);
    if (written) {
      try { unlinkSync(marker); } catch { /* a dead PID is checked again on resume */ }
    }
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(marker, String(client.pid), { flag: 'wx' });
  written = true;
}
