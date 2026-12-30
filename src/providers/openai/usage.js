// USD per million tokens, standard API-equivalent rates checked 2026-12-30.
// Exact IDs only. Use the higher published Standard rate when cumulative
// deltas cannot identify individual requests or the cache retention setting.
const rates = new Map([
  ['gpt-6.3-astra', { short: [8, 0.40, 40, 20], long: [16, 0.80, 60, 40] }],
  ['gpt-6.2-sol', { short: [2, 0.10, 10, 5], long: [4, 0.20, 15, 10] }],
  ['gpt-6.1-terra', { short: [1, 0.05, 5, 2.50], long: [2, 0.10, 7.50, 5] }],
  ['gpt-6-luna', { short: [0.10, 0.01, 0.50, 0.25], long: [0.20, 0.02, 0.75, 0.50] }],
]);
export const estimateSource = {
  date: '2026-12-30',
  url: 'https://developers.openai.com/api/docs/pricing?latest-pricing=standard&latest-pricing-expanded=true',
};

export function modelBudgetError(model, budget) {
  if (Number.isFinite(budget) && model !== 'auto' && !rates.has(model))
    return `API-equivalent rates are unavailable for ${model}. Choose a priced model or set the budget to unlimited.`;
}

const count = n => Number.isSafeInteger(n) && n >= 0;
const categories = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens'];

function breakdown(raw) {
  if (!raw) return null;
  const { inputTokens, cachedInputTokens, cacheWriteInputTokens = 0, outputTokens, reasoningOutputTokens, totalTokens } = raw;
  if (![inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens, totalTokens].every(count) ||
      cachedInputTokens + cacheWriteInputTokens > inputTokens || reasoningOutputTokens > outputTokens ||
      totalTokens !== inputTokens + outputTokens) return null;
  return { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens };
}

export function meterUsage(previous, usage, model) {
  const total = breakdown(usage?.total);
  if (!total) return { error: 'invalid cumulative token counts' };
  const delta = Object.fromEntries(categories.map(key => [key, total[key] - (previous?.[key] ?? 0)]));
  if (categories.some(key => delta[key] < 0) || delta.cachedInputTokens + delta.cacheWriteInputTokens > delta.inputTokens ||
      delta.reasoningOutputTokens > delta.outputTokens) return { error: 'inconsistent cumulative token counts' };
  const advanced = categories.some(key => delta[key] > 0);
  const modelRates = rates.get(model);
  const price = delta.inputTokens > 272_000 ? modelRates?.long : modelRates?.short;
  let costDelta = advanced ? null : 0;
  if (advanced && price) {
    const [input, cached, output, cacheWrite] = price;
    costDelta = ((delta.inputTokens - delta.cachedInputTokens - delta.cacheWriteInputTokens) * input +
      delta.cachedInputTokens * cached + delta.outputTokens * output + delta.cacheWriteInputTokens * cacheWrite) / 1e6;
  }
  const limit = usage.modelContextWindow;
  return {
    total, costDelta, advanced,
    contextTokens: count(usage.last?.totalTokens) ? usage.last.totalTokens : null,
    contextLimit: count(limit) && limit > 0 ? limit : null,
  };
}

export function quotaWindows(data) {
  const windows = [];
  for (const window of [data?.rateLimits?.primary, data?.rateLimits?.secondary]) {
    if (!Number.isFinite(window?.usedPercent) || window.usedPercent < 0) continue;
    windows.push({
      percent: window.usedPercent,
      minutes: count(window.windowDurationMins) ? window.windowDurationMins : null,
      resetsAt: count(window.resetsAt) ? window.resetsAt * 1000 : null,
    });
  }
  return windows;
}
