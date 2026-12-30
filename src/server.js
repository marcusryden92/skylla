// Web dashboard: tiny local HTTP server + SSE state stream, no dependencies.
// Binds 127.0.0.1 only. The browser tab is a disposable view; the run lives here.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { snapshot } from './util/snapshot.js';
import { readPrefs, writePref } from './util/prefs.js';
import { readBody, sendJson } from './util/http.js';

const requireCjs = createRequire(import.meta.url);

function launchOptions(payload) {
  const { dir, model, action, runId, task, effort, budget, provider } = payload;
  for (const [label, value, pattern] of [
    ['provider', provider, /^(claude|openai)$/], ['model', model, /^[a-z\d.[\]_-]{1,80}$/i],
    ['reasoning effort', effort, /^[a-z\d_-]{1,24}$/i], ['run ID', runId, /^[\w-]{1,80}$/],
  ]) {
    if (value != null && (typeof value !== 'string' || !pattern.test(value)))
      throw new Error(`Invalid ${label}.`);
  }
  if (dir != null && (typeof dir !== 'string' || !dir || dir.includes('\0'))) throw new Error('Invalid folder.');
  const cap = budget == null ? null : budget === 'unlimited' ? Infinity : budget;
  if (cap != null && cap !== Infinity && (!Number.isFinite(cap) || cap < 0))
    throw new Error('Budget must be a non-negative number or unlimited.');
  return { dir, model, action: action === 'resume' ? 'resume' : 'new', runId, task: typeof task === 'string' ? task : null,
    effort, budget: cap, provider };
}

function permissionMode(mode) {
  if (mode != null && !['manual', 'acceptEdits', 'auto', 'bypassPermissions'].includes(mode))
    throw new Error('Invalid permission mode.');
  return mode;
}

export function startServer({ state, onInput, onOpenFolder, onUpload, onLayout, onDiff, onMerge, onDiscard, onTranscript, onListRuns, onRemote, onTrust, isTrusted, onStart, onCatalog, onProviderAuth, onProviderContinuation, onContinueWithProvider, onGitTree, onLines, onInstances, onQuit, onProcs, onProcKill, host = '127.0.0.1', port = 0, token = null }) {
  // the dashboard UI: index.html plus the stylesheet and ES modules it loads
  const webDir = join(dirname(fileURLToPath(import.meta.url)), 'web');
  const htmlPath = join(webDir, 'index.html');
  const ASSET_TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
  const clients = new Set();

  // UI hot reload: snapshots carry the newest mtime among the UI files; clients reload
  // themselves when it changes (files are re-read per request, only the backend needs restarts)
  let uiStat = { at: 0, v: 0 };
  const uiVersion = () => {
    if (Date.now() - uiStat.at > 2000) {
      try {
        uiStat = { at: Date.now(), v: Math.max(...readdirSync(webDir).map(f => statSync(join(webDir, f)).mtimeMs)) };
      } catch { uiStat.at = Date.now(); }
    }
    return uiStat.v;
  };
  const snap = () => ({ ...snapshot(state), uiVersion: uiVersion() });

  const srv = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    // token required for ALL clients, local ones included: localhost requests can
    // come from any webpage in the user's browser (CSRF), not just our own UIs.
    // The dashboard, Electron window, and PWA all carry ?t= in their URL.
    const isLocal = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    // The one exception: the UI's own stylesheet and modules. They are static code with
    // no run data, and a module's relative imports cannot carry ?t= along.
    const asset = req.method === 'GET' && /^\/([\w-]+\.(js|css))$/.exec(u.pathname);
    if (asset) {
      let file = null;
      try { file = readFileSync(join(webDir, asset[1])); } catch { /* not a UI file: fall through to the routes below */ }
      if (file) {
        res.writeHead(200, { 'content-type': ASSET_TYPES[asset[2]], 'cache-control': 'no-cache' }).end(file);
        return;
      }
    }
    if (token && u.searchParams.get('t') !== token) {
      res.writeHead(401).end('unauthorized');
      return;
    }
    const localPort = srv.address()?.port;
    const localHost = [`127.0.0.1:${localPort}`, `localhost:${localPort}`, `[::1]:${localPort}`].includes(req.headers.host);
    const localDashboard = token && isLocal && localHost && req.headers.origin === `http://${req.headers.host}`;
    const launchMode = (mode, provider) => {
      if (mode === 'bypassPermissions' && provider !== 'claude' && !localDashboard)
        throw new Error('Enable Codex Bypass from the local dashboard.');
      return permissionMode(mode);
    };
    if (state.provider === 'openai' && state.permMode === 'bypassPermissions' &&
        req.method === 'POST' && !localDashboard && !['/quit', '/window-closed'].includes(u.pathname)) {
      res.writeHead(403).end('Codex Bypass input requires the local dashboard.');
      return;
    }
    if (u.pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(snap())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
    } else if (u.pathname === '/send' && req.method === 'POST') {
      readBody(req, res, body => {
        try {
          const { text, requestId } = JSON.parse(body);
          onInput(String(text ?? ''), requestId);
        } catch { /* ignore bad payloads */ }
        res.writeHead(204).end();
      });
    } else if (u.pathname === '/open' && req.method === 'POST') {
      readBody(req, res, async body => {
        let out;
        try {
          const payload = JSON.parse(body);
          const opts = launchOptions(payload);
          if (!opts.dir || !['current', 'resume', 'new'].includes(payload.mode)) throw new Error('Invalid folder action.');
          out = await onOpenFolder?.({ ...opts, mode: payload.mode, permMode: launchMode(payload.permMode, opts.provider) });
        } catch (e) { out = { ok: false, text: e.message }; }
        sendJson(res, out ?? { ok: false, text: 'unavailable' });
      });
    } else if (u.pathname === '/layout' && req.method === 'POST') {
      readBody(req, res, body => {
        try { onLayout?.(JSON.parse(body).tree ?? null); } catch { /* ignore */ }
        res.writeHead(204).end();
      });
    } else if (u.pathname === '/prefs' && req.method === 'POST') {
      readBody(req, res, body => {
        try { const { key, value } = JSON.parse(body); writePref(key, value); } catch { /* ignore bad payloads */ }
        res.writeHead(204).end();
      });
    } else if (u.pathname === '/remote' && req.method === 'POST') {
      const out = onRemote?.() ?? { ok: false, text: 'unavailable' };
      sendJson(res, out);
    } else if (u.pathname === '/qrlib.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' })
        .end(readFileSync(requireCjs.resolve('qrcode-generator')));
    } else if (u.pathname === '/manifest.json') {
      // PWA: Add to Home Screen on a phone -> standalone window, no browser chrome
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        name: 'skylla', short_name: 'skylla', display: 'standalone',
        background_color: '#0d1117', theme_color: '#161b22',
        start_url: token ? `/?t=${token}` : '/',
        icons: [{ src: token ? `/icon.png?t=${token}` : '/icon.png', sizes: '256x256', type: 'image/png' }],
      }));
    } else if (u.pathname === '/icon.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
        .end(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icon.png')));
    } else if (u.pathname === '/lines' && req.method === 'GET') {
      // a session's full line buffer, for scrollback past the broadcast tail
      const out = onLines?.(u.searchParams.get('name') ?? '') ?? { ok: false, lines: [] };
      sendJson(res, out);
    } else if (u.pathname === '/gittree' && req.method === 'GET') {
      // read-only history for the dashboard's git tile
      const send = out => sendJson(res, out ?? { ok: false, text: 'unavailable' });
      if (onGitTree) onGitTree(send); else send(null);
    } else if (u.pathname === '/procs' && req.method === 'GET') {
      // process census with kill power behind it: this machine's clients only
      if (!isLocal) { res.writeHead(403).end('local only'); return; }
      const send = out => sendJson(res, out ?? { ok: false, text: 'unavailable' });
      if (onProcs) onProcs(send); else send(null);
    } else if (u.pathname === '/prockill' && req.method === 'POST') {
      if (!isLocal) { res.writeHead(403).end('local only'); return; }
      readBody(req, res, body => {
        let pid = null;
        try { pid = Number(JSON.parse(body).pid); } catch { /* bad payload */ }
        const send = out => sendJson(res, out ?? { ok: false, text: 'unavailable' });
        if (Number.isInteger(pid) && pid > 0 && onProcKill) onProcKill(pid, send);
        else send({ ok: false, text: 'bad pid' });
      });
    } else if (u.pathname === '/instances' && req.method === 'GET') {
      // local only: the list carries the other instances' auth tokens
      if (!isLocal) { res.writeHead(403).end('local only'); return; }
      sendJson(res, onInstances?.() ?? []);
    } else if (['/quit', '/window-closed'].includes(u.pathname) && req.method === 'POST') {
      if (!isLocal) { res.writeHead(403).end('local only'); return; }
      // folder tabs close other instances from a dashboard on another port: let that
      // local origin read the reply (this endpoint only)
      const origin = req.headers.origin ?? '';
      if (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) res.setHeader('access-control-allow-origin', origin);
      const out = await onQuit?.({ electron: u.pathname === '/window-closed' }) ?? { ok: false, text: 'unavailable' };
      sendJson(res, out);
    } else if (u.pathname === '/trust' && req.method === 'GET') {
      const dir = u.searchParams.get('dir') ?? '';
      sendJson(res, { trusted: !!isTrusted?.(dir) });
    } else if (u.pathname === '/trust' && req.method === 'POST') {
      // local clients only: trusting a directory grants its .claude/settings.json
      // permission overrides, too much power for a remote (even tokened) client
      if (!isLocal) { res.writeHead(403).end('local only'); return; }
      readBody(req, res, body => {
        let out = { trusted: false };
        try { out = onTrust?.(String(JSON.parse(body).dir ?? '')) ?? out; } catch { /* unreadable config */ }
        sendJson(res, out);
      });
    } else if (u.pathname === '/start' && req.method === 'POST') {
      // start screen: new run or resume, in this or another folder
      readBody(req, res, async body => {
        let out = { ok: false, text: 'bad request' };
        try {
          const payload = JSON.parse(body);
          out = await onStart?.({ ...launchOptions(payload), mode: launchMode(payload.mode, payload.provider) })
            ?? { ok: false, text: 'unavailable' };
        } catch (e) { out = { ok: false, text: String(e.message ?? e) }; }
        sendJson(res, out);
      });
    } else if (u.pathname === '/catalog' && req.method === 'GET') {
      try {
        const provider = u.searchParams.get('provider') ?? 'claude';
        const opts = launchOptions({ provider, dir: u.searchParams.get('dir') });
        sendJson(res, await onCatalog?.(opts) ?? { ok: false, text: 'unavailable' });
      } catch (e) { sendJson(res, { ok: false, text: e.message }); }
    } else if (['/provider-auth', '/provider-continuation'].includes(u.pathname) && ['GET', 'POST'].includes(req.method)) {
      const start = req.method === 'POST';
      if (!token || !isLocal || !localHost || (start && req.headers.origin !== `http://${req.headers.host}`)) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader('cache-control', 'no-store');
      if (u.pathname === '/provider-continuation') {
        if (!start) {
          sendJson(res, onProviderContinuation?.() ?? { ok: false, text: 'Unavailable.' });
          return;
        }
        readBody(req, res, async body => {
          let out;
          try {
            const payload = JSON.parse(body);
            const { provider, model, runId: sourceId } = launchOptions(payload);
            out = await onContinueWithProvider?.({ provider, model, sourceId, handoff: payload.handoff });
          } catch (e) { out = { ok: false, text: e.message }; }
          sendJson(res, out ?? { ok: false, text: 'Unavailable.' });
        });
        return;
      }
      const provider = u.searchParams.get('provider');
      if (!['claude', 'openai'].includes(provider)) {
        res.writeHead(400).end();
        return;
      }
      try { sendJson(res, await onProviderAuth?.(provider, { start }) ?? { provider, status: 'unknown' }); }
      catch { sendJson(res, { provider, status: 'unknown' }); }
    } else if (u.pathname === '/runs') {
      const out = onListRuns?.(u.searchParams.get('dir') ?? '') ?? [];
      sendJson(res, out);
    } else if (u.pathname === '/diff' || u.pathname === '/transcript') {
      const fn = u.pathname === '/diff' ? onDiff : onTranscript;
      const out = fn?.(u.searchParams.get('name') ?? '') ?? { ok: false, text: 'unavailable' };
      sendJson(res, out);
    } else if ((u.pathname === '/merge' || u.pathname === '/discard') && req.method === 'POST') {
      const fn = u.pathname === '/merge' ? onMerge : onDiscard;
      const out = fn?.(u.searchParams.get('name') ?? '') ?? { ok: false, text: 'unavailable' };
      sendJson(res, out);
    } else if (u.pathname === '/upload' && req.method === 'POST') {
      if (state.provider === 'openai') {
        req.resume();
        res.writeHead(409).end('Codex uses workspace text tools. Dashboard attachments are unavailable.');
        return;
      }
      const name = (u.searchParams.get('name') || 'upload.bin').replace(/[^\w.\- ()]/g, '_').slice(0, 120);
      const target = u.searchParams.get('target') || '';
      const uploadRunDir = state.runDir;
      const chunks = [];
      let size = 0;
      req.on('data', c => {
        size += c.length;
        if (size > 50 * 1024 * 1024) { req.destroy(); return; } // 50MB cap
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          if (state.runDir !== uploadRunDir || onUpload?.(target, name, Buffer.concat(chunks)) === false)
            res.writeHead(409).end('The run changed before the upload finished.');
          else res.writeHead(204).end();
        }
        catch { res.writeHead(500).end(); }
      });
    } else {
      // re-read each request so tweaking the html needs no restart
      // saved prefs ride along in the page; '<' is escaped so no value can close the tag
      const prefs = JSON.stringify(readPrefs()).replace(/</g, '\\u003c');
      const html = readFileSync(htmlPath, 'utf8')
        .replace('<head>', () => `<head>\n<script>window.__SKYLLA_PREFS = ${prefs};</script>`);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    }
  });

  let timer = null;
  const broadcast = () => {
    if (timer) return; // coalesce bursts to ~10 fps
    timer = setTimeout(() => {
      timer = null;
      const data = `data: ${JSON.stringify(snap())}\n\n`;
      for (const c of clients) c.write(data);
    }, 100);
  };

  return new Promise(done => {
    // a /restart replacement reuses its predecessor's port, which frees on its exit
    let tries = 0;
    srv.on('error', e => {
      if (e.code === 'EADDRINUSE' && port && tries++ < 25) setTimeout(() => srv.listen(port, host), 200);
      else throw e;
    });
    srv.listen(port, host, () => {
      const shownHost = host === '0.0.0.0' ? '127.0.0.1' : host;
      const t = token ? `/?t=${token}` : '';
      const close = () => new Promise(resolve => {
        clearTimeout(timer);
        srv.close(resolve);
        srv.closeAllConnections();
      });
      done({ broadcast, close, url: `http://${shownHost}:${srv.address().port}${t}` });
    });
  });
}
