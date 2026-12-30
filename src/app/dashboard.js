// The default UI: HTTP dashboard in an Electron window (or a browser tab), plus
// what hangs off it - the instance registry, /restart, and the remote tunnel.
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { startServer } from '../server.js';
import { registerInstance, unregisterInstance } from '../util/instances.js';
import { hasCloudflared, lanAddress, openTunnel } from '../util/tunnel.js';
import { state, ctx, rerender, saveManifest } from './context.js';
import { handlers, spawnSelf } from './dashboard-handlers.js';

export async function startDashboard() {
  let { host } = ctx.cli;
  let port = 0;
  const useTunnel = ctx.cli.remote && hasCloudflared();
  if (ctx.cli.remote && !useTunnel) { // no cloudflared -> LAN fallback (same Wi-Fi only)
    host = lanAddress();
    port = 7777;
    console.log('cloudflared not found - remote limited to your Wi-Fi. For internet access: winget install Cloudflare.cloudflared');
  }
  // token always exists and is required on every request (the dashboard and
  // Electron window get it in their URL); full UUID so it can't be brute-forced.
  // a /restart replacement inherits port+token via env so open dashboards just reconnect
  if (process.env.SKYLLA_PORT) port = +process.env.SKYLLA_PORT || port;
  const isRestart = !!process.env.SKYLLA_PORT; // the existing window reconnects; don't open another
  const token = process.env.SKYLLA_TOKEN || randomUUID().replaceAll('-', '');
  delete process.env.SKYLLA_PORT; // never inherited further: a new-window spawn must get its own
  delete process.env.SKYLLA_TOKEN;
  const { broadcast, url } = await startServer({ state, host, port, token, ...handlers });
  ctx.rerender = broadcast;
  if (host !== '127.0.0.1') state.remoteUrl = url; // LAN mode: QR immediately
  console.log(`skylla dashboard: ${url}`);

  // instance registry: lets each dashboard show tabs for the other skylla windows
  const dashPort = new URL(url).port;
  const startedAt = Date.now();
  ctx.writeInstanceReg = () => registerInstance({ port: dashPort, token, cwd: state.cwd, runId: ctx.runId, provider: state.provider, startedAt });
  ctx.writeInstanceReg();
  process.on('exit', unregisterInstance);

  // /restart: spawn a replacement on the same port+token and exit; sessions stay
  // in their hosts, the replacement reattaches, open dashboards just reconnect
  ctx.requestRestart = () => {
    if (state.launcher) return { ok: false, text: 'nothing to restart yet - start or resume a run first' };
    if (state.provider === 'openai')
      return { ok: false, text: 'Codex supports cold resume. Close this run and use skylla resume ' + ctx.runId + '.' };
    saveManifest();
    spawnSelf(['-C', state.cwd, 'resume', ctx.runId], {
      env: { ...process.env, SKYLLA_PORT: String(dashPort), SKYLLA_TOKEN: token },
    });
    setTimeout(() => process.exit(0), 150); // let the HTTP response flush first
    return { ok: true, text: 'restarting - sessions stay warm in their hosts' };
  };

  // internet tunnel: also startable mid-run from the dashboard's Remote button
  let cfProc = null;
  process.on('exit', () => cfProc?.kill());
  ctx.requestRemote = () => {
    if (cfProc) return { ok: true, text: state.remoteUrl ?? 'tunnel already starting - QR appears when ready' };
    if (!hasCloudflared()) return { ok: false, text: 'cloudflared is not installed.\nRun once: winget install Cloudflare.cloudflared' };
    cfProc = openTunnel(dashPort, base => {
      if (state.remoteUrl?.startsWith(base)) return;
      state.remoteUrl = `${base}/?t=${token}`;
      console.log(`skylla remote (internet): ${state.remoteUrl}`);
      rerender();
    });
    cfProc.on('exit', () => { cfProc = null; });
    return { ok: true, text: 'starting tunnel - the QR button appears when ready' };
  };
  if (useTunnel) ctx.requestRemote();

  if (!isRestart) await openWindow(url);
}

async function openWindow(url) {
  try {
    const electronBin = (await import('electron')).default; // path to electron.exe
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // NOTE: no windowsHide here - it makes the Electron window start invisible
    spawn(electronBin, [join(dirname(ctx.entry), 'electron-main.cjs'), url], { stdio: 'ignore', detached: true, env }).unref();
  } catch {
    // electron not installed -> plain browser tab
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}
