// Spend gate: the orchestrator's @@PLAN waits here for Approve / Reject before any spawn.
import { send } from '../api.js';

export function PlanBar({ plan }) {
  const workers = (plan.workers ?? []).map(w => `${w.name}:${w.model}`).join('  ');
  const reject = () => {
    const reason = prompt('Reject reason (optional):') ?? '';
    send(`/reject ${reason}`.trim());
  };
  return (
    <div id="planbar">
      <span className="ttl">PLAN</span>
      <span className="det" id="plan-det">{plan.summary ?? ''}  —  {workers}</span>
      <span className="est" id="plan-est">{plan.estimate_eq != null ? `~${plan.estimate_eq}eq` : ''}</span>
      <button id="plan-approve" onClick={() => send('/approve')}>Approve</button>
      <button id="plan-reject" onClick={reject}>Reject</button>
    </div>
  );
}
