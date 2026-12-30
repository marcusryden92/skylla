// Weekly usage tally (API-equivalent $), persisted across runs in
// ~/.skylla-usage.json and reset when the week label changes.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const usageFile = join(homedir(), '.skylla-usage.json');

export const isoWeek = () => {
  const d = new Date();
  const jan1 = new Date(d.getFullYear(), 0, 1);
  return `${d.getFullYear()}-W${Math.ceil(((d - jan1) / 86400000 + jan1.getDay() + 1) / 7)}`;
};

export function readWeeklySpend() {
  const week = isoWeek();
  try {
    const data = JSON.parse(readFileSync(usageFile, 'utf8'));
    if (data.week === week && Number.isFinite(data.usd)) return data;
  } catch { /* fresh week */ }
  return { week, usd: 0 };
}

export function recordWeeklySpend(runDir, total, baseline, incomplete) {
  const data = readWeeklySpend();
  data.runs ??= {};
  const counted = data.runs[runDir] ?? baseline;
  if (total === counted && (!incomplete || data.incomplete)) return data;
  data.usd += Math.max(0, total - counted);
  data.runs[runDir] = Math.max(total, counted);
  data.incomplete ||= incomplete;
  const tmp = usageFile + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, usageFile);
  return data;
}
