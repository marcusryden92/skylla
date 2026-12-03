// Dialogs: Open Folder, the remote QR code, and the runs browser.
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { getJson, post } from '../api.js';
import { RunRow } from './Launcher.jsx';

// Open Folder (Electron only: needs the native directory picker). The folder is already
// picked; choose the model, and a new window or this one.
export function OpenFolderModal({ dir, defaultModel, onClose, onBrowseRuns }) {
  const [model, setModel] = useState(defaultModel);
  const open = mode => {
    post('/open', { dir, model, mode });
    onClose();
  };
  return (
    <div id="modal">
      <div id="modal-box">
        <h3>Open Folder</h3>
        <div className="dim" id="modal-dir">{dir}</div>
        <label>orchestrator model
          <select id="modal-model" value={model} onChange={e => setModel(e.target.value)}>
            <option value="auto">auto (ladder)</option>
            <option value="haiku">haiku</option>
            <option value="sonnet">sonnet</option>
            <option value="opus">opus</option>
            <option value="fable">fable</option>
          </select>
        </label>
        <div id="modal-row">
          <button id="modal-cancel" onClick={onClose}>Cancel</button>
          <button id="modal-resume" title="browse this folder's runs and resume one (new window)"
            onClick={() => { onClose(); onBrowseRuns(dir); }}>Browse Runs…</button>
          <button id="modal-here" onClick={() => open('current')}>This Window</button>
          <button id="modal-new" onClick={() => open('new')}>New Window</button>
        </div>
      </div>
    </div>
  );
}

// remote QR: scan the dashboard URL with a phone
export function QrModal({ url, onClose }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: 6, margin: 0 });
  }, [url]);
  return (
    <div id="qrmodal" onClick={onClose}>
      <div id="qr-box">
        <div id="qr-img" dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="dim" id="qr-url">{url}</div>
        <div className="dim">scan on the same network · Esc to close</div>
      </div>
    </div>
  );
}

// runs browser: pick any run of a folder to resume (new window)
export function RunsModal({ dir, onClose }) {
  const [runs, setRuns] = useState(null); // null while loading
  useEffect(() => {
    let stale = false;
    setRuns(null);
    getJson(`/runs?dir=${encodeURIComponent(dir)}`).then(list => { if (!stale) setRuns(list); });
    return () => { stale = true; };
  }, [dir]);
  const resume = run => {
    post('/open', { dir, mode: 'resume', runId: run.id });
    onClose();
  };
  return (
    <div id="runsmodal">
      <div id="runs-box">
        <h3>Resume a run</h3>
        <div className="dim" id="runs-dir">{dir}</div>
        <div id="runs-list">
          {!runs ? <div className="dim">loading…</div>
            : !runs.length ? <div className="dim">no runs in this folder yet</div>
            : runs.map((r, i) => <RunRow key={r.id} run={r} latest={i === 0} className="run-row lrun" onClick={() => resume(r)} />)}
        </div>
        <button id="runs-cancel" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}
