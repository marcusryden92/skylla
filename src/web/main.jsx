// Dashboard entry point. The server bundles this file and everything it imports into
// the app.js that index.html loads (see src/util/ui-bundle.js).
import { Component } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.js';
import { App } from './components/App.jsx';

// PWA wiring (dynamic so the manifest/icon URLs carry the auth token)
for (const [rel, href] of [['manifest', api('/manifest.json')], ['apple-touch-icon', api('/icon.png')]]) {
  const l = document.createElement('link');
  l.rel = rel; l.href = href;
  document.head.appendChild(l);
}

// A render error would otherwise leave an empty window with the run still going behind it:
// say what broke instead. The run is unaffected; reloading brings the dashboard back.
class CrashScreen extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ padding: 16, overflow: 'auto' }}>
        <p>The dashboard hit an error. Your run is still going. <button onClick={() => location.reload()}>Reload dashboard</button></p>
        <pre style={{ whiteSpace: 'pre-wrap', color: '#f87171' }}>{String(error?.stack ?? error)}</pre>
      </div>
    );
  }
}

createRoot(document.getElementById('root')).render(<CrashScreen><App /></CrashScreen>);
