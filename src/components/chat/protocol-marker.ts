/**
 * The words a Round Table's seats end a step with (review-chain.ts and round-table.ts read them: PLAN READY, NO
 * CHALLENGES, NO FINDINGS, APPROVED, AGREE), as the person sees them: taken off the reply's last line and shown as a small
 * chip. Only what is drawn changes; the host parses the reply as the agent wrote it. Shared by the desktop, the phone and
 * linked computers (no zod, no schemas).
 */
const MARKERS: [RegExp, string][] = [
  [/^PLAN READY\.?$/i, 'Plan ready'], [/^NO CHALLENGES\.?$/i, 'No challenges'], [/^NO FINDINGS\.?$/i, 'No findings'],
  [/^APPROVED\.?$/i, 'Approved'], [/^AGREE[.!]?$/i, 'Agree'],
];

/** The reply without its closing marker, and the chip's words; `marker` is null when the last line is not one. */
export function protocolMarker(text: string): { text: string; marker: string | null } {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  // As review-chain.ts's lastLine reads it: Markdown emphasis, quote marks and list dashes around the words do not count.
  const last = (lines.at(-1) ?? '').trim().replace(/^[*_`>\s-]+|[*_`\s]+$/g, '');
  const found = MARKERS.find(([pattern]) => pattern.test(last));
  if (!found) return { text, marker: null };
  return { text: lines.slice(0, -1).join('\n').replace(/\s+$/, ''), marker: found[1] };
}
