// Appearance settings (⚙): theme + line-width cap, persisted via prefs.
import { useEffect, useRef, useState } from 'react';
import { prefGet, prefSet } from '../api.js';
import { useOutside } from '../hooks.js';

export function useSettings() {
  const [settings, setSettings] = useState(() => ({
    theme: prefGet('skylla.theme') || 'cool',
    colw: prefGet('skylla.colw') || '', // '' = full width, else a cap in characters
  }));
  useEffect(() => {
    document.body.classList.toggle('warm', settings.theme === 'warm');
    window.skylla?.setTheme?.(settings.theme); // Electron: native caption buttons follow
    document.body.style.setProperty('--colw', settings.colw ? settings.colw + 'ch' : 'none');
  }, [settings]);
  const set = (key, value) => {
    setSettings(prev => ({ ...prev, [key]: value }));
    prefSet('skylla.' + key, value);
  };
  return [settings, set];
}

const THEMES = [['cool', 'Cool'], ['warm', 'Warm']];
const WIDTHS = [['', 'Full'], ['80', '80'], ['100', '100'], ['120', '120']];

// buttonRef: the ⚙ button, which toggles the menu itself
export function SettingsMenu({ settings, onSet, onClose, buttonRef }) {
  const ref = useRef(null);
  useOutside('click', [ref, buttonRef], onClose, true);
  const row = (key, options) => (
    <div className="sm-row">
      {options.map(([v, label]) => (
        <button key={v} className={settings[key] === v ? 'cur' : undefined} onClick={() => onSet(key, v)}>{label}</button>
      ))}
    </div>
  );
  return (
    <div id="settingsmenu" ref={ref}>
      <div className="sm-sec">Theme</div>
      {row('theme', THEMES)}
      <div className="sm-sec">Line width</div>
      {row('colw', WIDTHS)}
    </div>
  );
}
