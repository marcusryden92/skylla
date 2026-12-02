// Remote access: an internet tunnel through cloudflared, or the machine's LAN address.
import { spawn, spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';

export const hasCloudflared = () => spawnSync('where', ['cloudflared'], { windowsHide: true }).status === 0;

// first non-internal IPv4 address (same Wi-Fi only), or loopback when there is none
export const lanAddress = () =>
  Object.values(networkInterfaces()).flat()
    .find(i => i && !i.internal && i.family === 'IPv4')?.address ?? '127.0.0.1';

// Start `cloudflared tunnel` for a local port. onUrl gets the public
// https://<name>.trycloudflare.com address each time cloudflared prints one.
// Returns the child process.
export function openTunnel(port, onUrl) {
  const proc = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
  const sniff = d => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m) onUrl(m[0]);
  };
  proc.stdout.on('data', sniff);
  proc.stderr.on('data', sniff);
  return proc;
}
