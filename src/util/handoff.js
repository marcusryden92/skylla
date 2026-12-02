// Plain-language handoff detection ("hand off to a fresh agent", "replace yourself").
// The wording is only a hint, never a trigger: the caller reminds the model of
// the real mechanism and the model decides.
export function looksLikeHandoff(text) {
  const t = text.toLowerCase();
  if (/\breplace (you|yourself)\b/.test(t)) return true;
  if (/\b(fresh|new) (agent|session|context)\b/.test(t) && /\b(take over|takes over|replace|replaces|continue|hand)/.test(t)) return true;
  return /\bhand ?(off|over)\b/.test(t) && /\b(you|yourself|fresh|new|another|next|agent|session)\b/.test(t)
    && !/\bhand ?off (file|doc|note)s?\b/.test(t);
}
