// Talking to the skylla server: tokened URLs and server-saved preferences.
// remote mode: carry the auth token from the URL on every request
const TOKEN = new URLSearchParams(location.search).get('t');
export const api = p => TOKEN ? p + (p.includes('?') ? '&' : '?') + 't=' + TOKEN : p;

// preferences: saved by the server (localStorage is per port, and ports are random)
export function prefGet(key) {
  const v = window.__SKYLLA_PREFS?.[key];
  if (v != null) return v;
  try { return localStorage.getItem(key); } catch { return null; }
}
export function prefSet(key, value) { // value null removes
  const prefs = window.__SKYLLA_PREFS ??= {};
  if (value === null) delete prefs[key]; else prefs[key] = value;
  try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch { /* no storage */ }
  fetch(api('/prefs'), { method: 'POST', body: JSON.stringify({ key, value }) }).catch(() => { /* best effort */ });
}
// migration: hand the server any choice only this origin's localStorage knows about
for (const key of ['skylla.theme', 'skylla.colw', 'skylla.launcherModel', 'skylla.launcherBudget', 'skylla.launcherEffort']) {
  const v = prefGet(key);
  if (v != null && window.__SKYLLA_PREFS?.[key] == null) prefSet(key, v);
}
