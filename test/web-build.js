// Free check that the dashboard UI (React + JSX in src/web) still bundles. No server, no API calls.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUiBundler } from '../src/util/ui-bundle.js';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'web');
const { js, error } = await createUiBundler(webDir)(1);
if (error) { console.error(error.message); process.exit(1); }
console.log(`web-build ok: app.js ${(js.length / 1024).toFixed(0)} kB`);
