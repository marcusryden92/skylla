// Dashboard preferences live server-side: each instance has a random port, so the
// page's localStorage (per origin) starts empty every time.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

const prefsFile = () => join(homedir(), '.skylla', 'prefs.json');

export function readPrefs() {
  try {
    const p = JSON.parse(readFileSync(prefsFile(), 'utf8'));
    return Object.fromEntries(Object.entries(p ?? {}).filter(([, v]) => typeof v === 'string'));
  } catch { return {}; }
}

// value null deletes the key. Bad keys and oversized values are ignored.
export function writePref(key, value) {
  if (typeof key !== 'string' || !/^skylla\.[\w.-]{1,64}$/.test(key)) return;
  if (value !== null && (typeof value !== 'string' || value.length > 2048)) return;
  const prefs = readPrefs();
  if (value === null) delete prefs[key]; else prefs[key] = value;
  try {
    const file = prefsFile();
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(prefs));
    renameSync(tmp, file);
  } catch { /* best effort */ }
}
