/**
 * The words a Round Table's seats end a step with (review-chain.ts and round-table.ts read them: PLAN READY, NO
 * CHALLENGES, NO FINDINGS, APPROVED, AGREE), as the person sees them: taken off the reply's last line and shown as a small
 * chip. Only what is drawn changes; the host parses the reply as the agent wrote it. Shared by the desktop, the phone and
 * linked computers (no zod, no schemas).
 */
const MARKERS: [RegExp, string][] = [
  [/^PLAN READY\.?$/, 'Plan ready'], [/^NO CHALLENGES\.?$/, 'No challenges'], [/^NO FINDINGS\.?$/, 'No findings'], [/^APPROVED\.?$/, 'Approved'],
];
/** AGREE counts only as the whole reply (round-table.ts AGREES): "AGREE" ending a longer reply is not agreement, so no chip. */
const AGREES = /^\**AGREE\**[.!]?$/;

/**
 * The reply without its closing marker, and the chip's words; `marker` is null when the last line is not one. Only an
 * exact protocol line counts: the step word in capitals, alone on its line, at most in emphasis or quote marks
 * ("**PLAN READY**", "> `APPROVED`"). "- Approved", a list item in the agent's own words, stays as written.
 */
export function protocolMarker(text: string): { text: string; marker: string | null } {
  if (AGREES.test(text.trim())) return { text: '', marker: 'Agree' };
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  const last = (lines.at(-1) ?? '').trim().replace(/^[*_`>\s]+|[*_`\s]+$/g, '');
  const found = MARKERS.find(([pattern]) => pattern.test(last));
  if (!found) return { text, marker: null };
  return { text: lines.slice(0, -1).join('\n').replace(/\s+$/, ''), marker: found[1] };
}
