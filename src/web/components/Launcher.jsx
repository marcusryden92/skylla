// Start screen: shown on a blank launch; nothing runs until you pick.
import { ago, BYPASS_WARNING } from '../util.js';
import { budgetOf } from '../launcher.js';
import { Logo } from './Logo.jsx';

// "2026-11-25T21-23-24" (UTC) -> local "25 Nov 2026, 22:23"
function runWhen(id) {
  const m = id.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)/);
  if (!m) return id;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// one run in a resume list: what it was about, then when/what/how much
export function RunRow({ run: r, latest, className, onClick }) {
  const model = String(r.orch).replace('claude-', '').replace(/-[0-9].*$/, '');
  return (
    <div className={className} title={`resume this run (${r.id})`} onClick={onClick}>
      <span className={'runtitle' + (r.titleFromTask ? '' : ' fallback')}>{r.title ?? r.id}</span>
      {r.last && <span className="runlast">↳ {r.last}</span>}
      <span className="runmeta">
        {latest && <span className="latest">most recent</span>}
        <span>active {r.lastActive ? ago(r.lastActive) : runWhen(r.id)}</span>
        <span>started {runWhen(r.id)}</span>
        <span>{model}</span>
        <span>{r.replies ?? 0} repl{r.replies === 1 ? 'y' : 'ies'}</span>
        {!!r.workers && <span>{r.workers} worker{r.workers === 1 ? '' : 's'}</span>}
        <span>{(r.cost ?? 0).toFixed(2)}eq</span>
      </span>
    </div>
  );
}

// a row of pick-one buttons
function Choices({ options, value, onPick }) {
  return options.map(([v, label, extra = {}]) => (
    <button key={v} {...extra} className={'lbtn' + (extra.className ? ' ' + extra.className : '') + (v === value ? ' sel' : '')}
      onClick={() => onPick(v)}>{label}</button>
  ));
}

const MODELS = [
  ['sonnet', 'Sonnet'], ['opus', 'Opus'], ['fable', 'Fable'],
  ['auto', 'Auto', { title: 'starts on sonnet, climbs to opus/fable only when the orchestrator escalates' }],
];
const EFFORTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Xhigh'], ['max', 'Max']];
const MODES = [
  ['manual', 'Ask all'], ['acceptEdits', 'Accept edits'], ['auto', 'Auto'],
  ['bypassPermissions', 'Bypass', { className: 'bypass' }],
];

export function Launcher({ launcher: l }) {
  const cap = budgetOf(l.budget);
  const pickMode = v => {
    if (v === 'bypassPermissions' && l.mode !== v && !confirm(BYPASS_WARNING)) return;
    l.setMode(v);
  };
  return (
    <div id="launcher">
      <div className="lcard">
        <div className="lhead"><Logo strokeWidth={40} />SKYLLA</div>
        <div className="lbox">
          <div className="lsec">Folder</div>
          <div className="lfolder">
            <span id="l-dir">{l.dir}</span>
            {window.skylla && <button className="lbtn" id="l-pick" onClick={l.pickFolder}>Change…</button>}
          </div>
        </div>
        <div className="lbox">
          <div className="lsec">Start a new run</div>
          <div className="lmodels" id="l-models">
            <Choices options={MODELS} value={l.model} onPick={l.setModel} />
            <span className="spacer" />
            <button className="lbtn primary" id="l-start" onClick={() => l.launch({ action: 'new' })}>Start</button>
          </div>
          <div className="lmodels" id="l-efforts" title="reasoning effort for the orchestrator; click again for the default">
            <span className="lrowlbl">Effort</span>
            <Choices options={EFFORTS} value={l.effort} onPick={v => l.setEffort(l.effort === v ? null : v)} />
          </div>
          <div className="lmodels" id="l-modes" title="permission mode for every session in the run">
            <span className="lrowlbl">Mode</span>
            <Choices options={MODES} value={l.mode} onPick={pickMode} />
          </div>
          <div className="lbudget">
            <label htmlFor="l-budget">budget</label>
            <input id="l-budget" type="text" inputMode="decimal" placeholder="10 or unlimited"
              title={'a number, or "unlimited" for no cap'}
              value={l.budget} onChange={e => l.setBudget(e.target.value)} />
            <span>eq · per worker <span id="l-budget-pw">{cap == null ? '?' : cap === 'unlimited' ? '∞ ' : String(Math.round(cap / 2 * 100) / 100)}</span>eq</span>
          </div>
          <div className="lhint">Or type your first task below and press Enter. The budget also applies when resuming, if you change it.</div>
        </div>
        <div className="lbox">
          <div className="lsec">Resume a previous run in this folder</div>
          <div className="lruns" id="l-runs" ref={l.runsRef}>
            {!l.runs ? <div className="lhint">loading…</div>
              : !l.runs.length ? <div className="lhint">No previous runs in this folder.</div>
              : l.runs.map((r, i) => (
                <RunRow key={r.id} run={r} latest={i === 0} className="lrun"
                  onClick={() => l.launch({ action: 'resume', runId: r.id })} />
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}
