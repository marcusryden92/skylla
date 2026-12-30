// The provider reports the length of each quota window in minutes.
// Refresh time is tracked separately in planUsage.liveAt.
export function quotaPeriod(minutes) {
  if (!Number.isSafeInteger(minutes) || minutes <= 0) return 'quota';
  if (minutes === 7 * 1440) return 'weekly';
  if (minutes === 1440) return 'daily';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const mins = minutes % 60;
  return [days && days + 'd', hours && hours + 'h', mins && mins + 'm'].filter(Boolean).join(' ');
}

export function quotaSummary(windows) {
  return windows?.map(w => `${quotaPeriod(w.minutes)} ${w.percent}% used`).join(' · ') || 'unavailable';
}
