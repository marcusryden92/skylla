// The dashboard UI is React + JSX (src/web). esbuild bundles it in memory into the
// single module the page loads, so there is no build step: edit a file, the page reloads.
import { build } from 'esbuild';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// newest mtime among the UI files (folders included, so a deleted file counts as a change)
export function uiMtime(webDir) {
  return Math.max(...readdirSync(webDir, { recursive: true }).map(f => statSync(join(webDir, f)).mtimeMs));
}

// A broken edit must not leave a blank window: show the build error, and reload once
// the files change again (the snapshot stream carries the UI version).
const errorPage = message => `
const pre = document.createElement('pre');
pre.style.cssText = 'margin:0;padding:16px;white-space:pre-wrap;color:#f87171;font:13px Consolas,monospace';
pre.textContent = ${JSON.stringify('skylla: the dashboard UI failed to build\n\n' + message)};
document.body.append(pre);
const t = new URLSearchParams(location.search).get('t');
let seen = null;
new EventSource('/events' + (t ? '?t=' + t : '')).onmessage = e => {
  const v = JSON.parse(e.data).uiVersion;
  if (seen && v !== seen) location.reload();
  seen = v;
};
`;

export function createUiBundler(webDir) {
  let cache = { version: null, result: null };
  // -> { js, map }; one build per UI version, shared by every request for it
  return function bundle(version) {
    if (cache.version !== version || !cache.result) {
      const result = build({
        entryPoints: [join(webDir, 'main.jsx')],
        outfile: join(webDir, 'app.js'), // names the outputs only: nothing is written to disk
        write: false,
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        minify: true,
        sourcemap: 'linked',
        define: { 'process.env.NODE_ENV': '"production"' },
        logLevel: 'silent',
      }).then(
        r => ({
          js: r.outputFiles.find(f => f.path.endsWith('.js')).text,
          map: r.outputFiles.find(f => f.path.endsWith('.map')).text,
          error: null,
        }),
        e => ({ js: errorPage(String(e.message ?? e)), map: '{}', error: e }),
      );
      cache = { version, result };
    }
    return cache.result;
  };
}
