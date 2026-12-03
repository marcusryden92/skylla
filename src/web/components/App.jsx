// The dashboard: every server snapshot flows from here down into the components.
import { useEffect, useRef, useState } from 'react';
import { uploadFile } from '../api.js';
import { hasTile } from '../layout.js';
import { useDocumentEvent } from '../hooks.js';
import { useDashboard, gridSize } from '../state.js';
import { useLauncher, ensureTrust } from '../launcher.js';
import { Titlebar, ORCH_MODELS } from './Titlebar.jsx';
import { Tabs } from './Tabs.jsx';
import { SettingsMenu, useSettings } from './SettingsMenu.jsx';
import { Launcher } from './Launcher.jsx';
import { Grid } from './Grid.jsx';
import { PlanBar } from './PlanBar.jsx';
import { Viewer } from './Viewer.jsx';
import { OpenFolderModal, QrModal, RunsModal } from './Modals.jsx';
import { InputBar } from './InputBar.jsx';
import { StatusBar } from './StatusBar.jsx';

export function App() {
  const gridRef = useRef(null);
  const [{ s, offline, tree }, dispatch] = useDashboard(gridRef);
  const launcher = useLauncher(s);
  const [settings, setSetting] = useSettings();

  // overlays, one piece of state each: null/false = closed
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsBtnRef = useRef(null);
  const [viewer, setViewer] = useState(null);         // { kind: 'transcript' | 'diff', name }
  const [openFolder, setOpenFolder] = useState(null); // the picked folder
  const [runsDir, setRunsDir] = useState(null);       // folder whose runs are being browsed
  const [qrOpen, setQrOpen] = useState(false);
  const [maxName, setMaxName] = useState(null);
  const maximized = hasTile(tree, maxName) ? maxName : null; // a tile that goes away takes its maximize with it
  const toggleMax = name => setMaxName(maximized === name ? null : name);

  // Esc: close viewer, else modal, else un-maximize
  useDocumentEvent('keydown', e => {
    if (e.key !== 'Escape') return;
    if (viewer) return setViewer(null);
    if (qrOpen) return setQrOpen(false);
    if (runsDir) return setRunsDir(null);
    if (openFolder) return setOpenFolder(null);
    setMaxName(null);
  });

  // files dropped anywhere upload to the orchestrator; dropped on a panel, to that session
  useDocumentEvent('dragover', e => {
    if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault();
  });
  useDocumentEvent('drop', e => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    const target = e.target.closest?.('.panel')?.dataset.name ?? '';
    for (const f of e.dataTransfer.files) uploadFile(f, target);
  });

  // a folder's .claude settings only apply once it is trusted: ask when the run's folder is first known
  const cwd = s?.cwd;
  useEffect(() => { if (cwd) ensureTrust(cwd); }, [cwd]);

  const pickFolder = async () => {
    const dir = await window.skylla.pickFolder();
    if (!dir) return;
    await ensureTrust(dir);
    setOpenFolder(dir);
  };
  const orchLabel = s?.orchestrator?.label;

  return <>
    <Titlebar
      s={s}
      onToggleTile={name => dispatch({ type: 'toggleTile', name, grid: gridSize(gridRef.current) })}
      onOpenFolder={pickFolder}
      onBrowseRuns={setRunsDir}
      onShowQr={() => setQrOpen(true)}
      settingsBtnRef={settingsBtnRef}
      onToggleSettings={() => setSettingsOpen(open => !open)}
    />
    <Tabs />
    {settingsOpen && (
      <SettingsMenu settings={settings} onSet={setSetting} onClose={() => setSettingsOpen(false)} buttonRef={settingsBtnRef} />
    )}
    {s?.launcher && <Launcher launcher={launcher} />}
    <Grid
      gridRef={gridRef} s={s} tree={tree} dispatch={dispatch}
      maximized={maximized} onToggleMax={toggleMax}
      onTranscript={name => setViewer({ kind: 'transcript', name })}
      onDiff={name => setViewer({ kind: 'diff', name })}
    />
    {s?.pendingPlan && !s.planApproved && <PlanBar plan={s.pendingPlan} />}
    {viewer && <Viewer view={viewer} onClose={() => setViewer(null)} />}
    {openFolder && (
      <OpenFolderModal
        dir={openFolder}
        defaultModel={ORCH_MODELS.includes(orchLabel) ? orchLabel : 'auto'} // whatever this window's orchestrator is running
        onClose={() => setOpenFolder(null)}
        onBrowseRuns={setRunsDir}
      />
    )}
    {qrOpen && s?.remoteUrl && <QrModal url={s.remoteUrl} onClose={() => setQrOpen(false)} />}
    {runsDir && <RunsModal dir={runsDir} onClose={() => setRunsDir(null)} />}
    <InputBar s={s} launcher={launcher} onBrowseRuns={setRunsDir} />
    <StatusBar s={s} offline={offline} />
  </>;
}
