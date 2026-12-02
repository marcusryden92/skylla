// Weekly usage tally (API-equivalent $), persisted across runs in
// ~/.skylla-usage.json and reset when the week label changes.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const usageFile = join(homedir(), '.skylla-usage.json');

export const isoWeek = () => {
  const d = new Date();
  const jan1 = new Date(d.getFullYear(), 0, 1);
  return `${d.getFullYear()}-W${Math.ceil(((d - jan1) / 86400000 + jan1.getDay() + 1) / 7)}`;
};

// Add `delta` dollars to this week's tally; returns the week's new total.
export function addWeeklySpend(delta) {
  let data = { week: isoWeek(), usd: 0 };
  try { const f = JSON.parse(readFileSync(usageFile, 'utf8')); if (f.week === data.week) data = f; } catch { /* fresh week */ }
  data.usd += delta;
  writeFileSync(usageFile, JSON.stringify(data));
  return data.usd;
}
