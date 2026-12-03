// Custom title bar (the window is frameless): tile toggles, backend controls,
// orchestrator model and permission mode.
import { useEffect, useRef, useState } from 'react';
import { postJson, send } from '../api.js';
import { BYPASS_WARNING } from '../util.js';
import { Logo } from './Logo.jsx';

export const ORCH_MODELS = ['haiku', 'sonnet', 'opus', 'fable'];

// A <select> showing a server-side value: it follows the server (value, once known),
// except while the user has it open, so a snapshot can't change it under the cursor.
function ServerSelect({ value, fallback, onPick, children, ...rest }) {
  const ref = useRef(null);
  const [shown, setShown] = useState(value ?? fallback);
  useEffect(() => {
    if (value != null && document.activeElement !== ref.current) setShown(value);
  });
  return (
    <select ref={ref} {...rest} value={shown}
      onChange={e => {
        const v = e.target.value;
        e.target.blur();
        if (onPick(v) !== false) setShown(v); // false: the user backed out, keep what the server has
      }}>
      {children}
    </select>
  );
}

export function Titlebar({ s, onToggleTile, onOpenFolder, onBrowseRuns, onShowQr, settingsBtnRef, onToggleSettings }) {
  const launcher = !!s?.launcher;
  const hideOnLauncher = launcher ? { display: 'none' } : undefined; // controls that only make sense with a run going
  const orchModel = ORCH_MODELS.includes(s?.orchestrator?.label) ? s.orchestrator.label : null;
  const startRemote = async () => {
    const r = await postJson('/remote');
    if (!r.ok) alert(r.text);
  };
  return (
    <div id="titlebar">
      <Logo className="logo" strokeWidth={56} />
      <b>SKYLLA</b>
      {window.skylla && <button id="open-folder" onClick={onOpenFolder}>Open Folder</button>}
      <button id="shell-btn" style={hideOnLauncher} title="toggle the shared shell console tile" onClick={() => onToggleTile('::shell')}>Shell</button>
      <button id="git-btn" title="toggle a read-only git history tile" onClick={() => onToggleTile('::git')}>Git</button>
      <button id="resume-btn" style={hideOnLauncher} title="resume this folder's latest run in a new window"
        onClick={() => { if (s?.cwd) onBrowseRuns(s.cwd); }}>Resume</button>
      <button id="restart-btn" title="restart the skylla backend; sessions keep running in their hosts" onClick={() => send('/restart')}>Restart</button>
      {/* Remote starts the tunnel mid-run; QR takes over once the URL exists */}
      {s?.remoteUrl
        ? <button id="qr-btn" title="scan with your phone to open the dashboard" onClick={onShowQr}>QR</button>
        : <button id="remote-btn" title="expose this dashboard over the internet (cloudflared tunnel)" onClick={startRemote}>Remote</button>}
      <span className="lbl" style={hideOnLauncher}>Orch</span>
      {/* swaps mid-run via handoff (same path as "@orch /model X") */}
      <ServerSelect id="orch-model" style={hideOnLauncher} value={orchModel} fallback="haiku" onPick={v => { send(`@orch /model ${v}`); }}>
        <option value="haiku">Haiku</option>
        <option value="sonnet">Sonnet</option>
        <option value="opus">Opus</option>
        <option value="fable">Fable</option>
      </ServerSelect>
      <span className="lbl">Mode</span>
      <ServerSelect id="perm-mode" title="permission mode for all sessions"
        className={s?.permMode === 'bypassPermissions' ? 'danger' : undefined}
        value={s?.permMode ?? null} fallback="manual"
        onPick={mode => {
          if (mode === 'bypassPermissions' && !confirm(BYPASS_WARNING)) return false;
          send(`/mode ${mode}`);
        }}>
        <option value="manual">Ask all</option>
        <option value="acceptEdits">Accept edits</option>
        <option value="auto">Auto</option>
        <option value="bypassPermissions">Bypass</option>
      </ServerSelect>
      <button id="settings-btn" ref={settingsBtnRef} title="appearance settings" onClick={onToggleSettings}>⚙</button>
      <span className="cwd" id="cwd">{s?.cwd ?? ''}</span>
    </div>
  );
}
