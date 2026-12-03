// Folder tabs: one per running skylla instance on this machine (local clients only).
// The strip stays hidden with fewer than two instances.
import { useEffect, useState } from 'react';
import { api } from '../api.js';

const baseName = cwd => String(cwd ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(cwd ?? '');

export function Tabs() {
  const [list, setList] = useState([]);
  const [closed, setClosed] = useState(false); // this window's own instance was closed from its tab

  const refresh = async () => {
    try {
      const r = await fetch(api('/instances'));
      if (!r.ok) throw 0;
      const l = await r.json();
      setList(Array.isArray(l) ? l : []);
    } catch { setList([]); }
  };
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 15000);
    return () => clearInterval(id);
  }, []);

  const close = async i => {
    if (!confirm('Close the skylla instance for ' + i.cwd + '? Its sessions keep running in their hosts and can be resumed later.')) return;
    try {
      // no custom headers: stays a CORS "simple request", so no preflight is needed
      const r = await fetch('http://127.0.0.1:' + encodeURIComponent(i.port) + '/quit?t=' + encodeURIComponent(i.token), { method: 'POST' });
      if (!(await r.json()).ok) throw 0;
    } catch {
      alert('Could not close that instance. If it is running an older backend, restart it first.');
      return refresh();
    }
    if (i.self) setClosed(true);
    refresh();
  };
  const open = i => {
    location.href = 'http://' + location.hostname + ':' + encodeURIComponent(i.port) + '/?t=' + encodeURIComponent(i.token);
  };

  const counts = {};
  for (const i of list) counts[baseName(i.cwd)] = (counts[baseName(i.cwd)] ?? 0) + 1;
  return <>
    <div id="tabs" hidden={list.length < 2}>
      {list.length >= 2 && list.map(i => (
        <div key={i.port} className={'tab' + (i.self ? ' cur' : '')} title={String(i.cwd ?? '')}
          onClick={i.self ? undefined : () => open(i)}>
          {/* two instances of one folder are told apart by port */}
          <span>{baseName(i.cwd) + (counts[baseName(i.cwd)] > 1 ? ':' + i.port : '')}</span>
          <button className="tabx" title="close this instance" onClick={e => { e.stopPropagation(); close(i); }}>✕</button>
        </div>
      ))}
    </div>
    {closed && <div id="closed">This skylla instance is closed. You can close this window.</div>}
  </>;
}
