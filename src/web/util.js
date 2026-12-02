// Small pure helpers shared by every dashboard module.
export const COLOR = {
  cyan: '#22d3ee', green: '#4ade80', yellow: '#facc15',
  magenta: '#e879c9', blue: '#60a5fa', red: '#f87171', white: '#e5e7eb',
};
export const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// markdown-lite: enough to make Claude's habitual **bold**, `code`, and # headings readable
export function md(s) {
  return s
    .replace(/^(#{1,4})\s+(.*)$/, (_, h, t) => `<span class="mdhead">${t}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<span class="mdcode">$1</span>')
    .replace(/^[-*]\s+/, '• ');
}

export function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : Math.round(m / 60) + 'h ago';
}
