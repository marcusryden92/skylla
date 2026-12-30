// Electron shell: one dark window pointed at skylla's local dashboard server.
// Launched by src/index.js as: electron electron-main.cjs <url>
const { app, BrowserWindow, ipcMain, dialog, screen, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const url = process.argv[process.argv.length - 1];

app.setAppUserModelId('skylla'); // required for Windows toast notifications

// window chrome per theme (keep in sync with --bg/--panel/--text in web/styles.css)
const THEMES = {
  cool: { bg: '#0d1117', panel: '#161b22', text: '#c9d1d9' },
  neutral: { bg: '#121212', panel: '#1a1a1a', text: '#d0d0d0' },
  warm: { bg: '#17120d', panel: '#201913', text: '#d8cdbc' },
};
function savedTheme() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.skylla', 'prefs.json'), 'utf8'));
    return THEMES[p['skylla.theme']] ? p['skylla.theme'] : 'cool';
  } catch { return 'cool'; }
}

app.whenReady().then(() => {
  // size to the work area so the taskbar never crops the bottom
  const wa = screen.getPrimaryDisplay().workArea;
  const t = THEMES[savedTheme()]; // saved theme from the first frame, no cool flash
  const win = new BrowserWindow({
    x: wa.x, y: wa.y, width: wa.width, height: wa.height,
    backgroundColor: t.bg,
    title: 'skylla',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    titleBarStyle: 'hidden', // our own header; native min/max/close overlaid
    titleBarOverlay: { color: t.panel, symbolColor: t.text, height: 34 },
    webPreferences: { preload: path.join(__dirname, 'electron-preload.cjs') },
  });
  ipcMain.on('set-theme', (_e, name) => {
    const th = THEMES[name];
    if (!th || win.isDestroyed()) return;
    win.setBackgroundColor(th.bg);
    try { win.setTitleBarOverlay({ color: th.panel, symbolColor: th.text }); } catch { /* not overlaid */ }
  });
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  // right-click menu: cut/copy/paste in the input, copy on selected panel text
  win.webContents.on('context-menu', (_e, params) => {
    const items = params.isEditable
      ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]
      : params.selectionText ? [{ role: 'copy' }] : [];
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
  win.loadURL(url);
});

app.on('window-all-closed', async () => {
  try { await fetch(new URL('/window-closed' + new URL(url).search, url), { method: 'POST', signal: AbortSignal.timeout(6000) }); }
  catch { /* backend may have already closed */ }
  app.quit();
});
