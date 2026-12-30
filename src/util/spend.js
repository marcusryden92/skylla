export function spendStatus(sessions) {
  const cost = sessions.reduce((sum, session) => sum + (session.cost ?? 0), 0);
  const incomplete = sessions.some(session => session.meteringGap || session.meteringPending);
  return { cost, incomplete };
}

export const runSessions = state => [state.orchestrator, ...state.workers, ...(state.retired ?? [])].filter(Boolean);

export function formatSpend({ cost = 0, incomplete }, provider) {
  if (incomplete && cost === 0) return 'unavailable';
  return `${incomplete ? '≥' : ''}$${cost.toFixed(2)}${provider === 'openai' ? ' API estimate' : 'eq'}`;
}
