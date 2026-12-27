import { inQuietHours, type QuietHours } from '../../../shared/quiet-hours';

/**
 * The short Discord notice of a routine's run that ended while Trace was closed (docs/bots.md, section 18.13). Trace writes
 * the words and gives the bot channel's posting address with its routine table, in memory only; the runner adds the time
 * and posts it. Never a word of the run's answer: the runner does not read that. Copied into the runner's kit with
 * quiet-hours.ts and cron.ts, so it imports nothing else of Trace.
 */
export interface RunnerNotice {
  /** The channel's own Discord webhook. A secret: whoever has it can post there, so it goes into no record, error or log. */
  url: string;
  /** What to say of a run that ended well (left out: nothing is said), and of one that did not. */
  done?: string; failed: string; quiet?: QuietHours | null;
}
/**
 * `sent`: Discord took it. `failed`: it did not. `gone`: the address no longer works (the webhook was deleted). `unsure`:
 * Discord was asked and no clear answer came, so it may be there; it is never sent again (Discord has no way to say "once").
 */
export type NoticeResult = 'sent' | 'failed' | 'gone' | 'unsure';
export interface NoticeOptions { fetch?: typeof fetch; now?: () => Date; sleep?: (ms: number) => Promise<void>; /** A Trace is back: it tells the run itself, so nothing more is tried. */ stop?: () => boolean; timeoutMs?: number }

/** The waits before a second and a third try, only after a try that surely did not reach Discord (a computer just awake has no network yet). */
export const NOTICE_WAITS_MS = [5_000, 30_000]; const LONGEST_WAIT_MS = 60_000;
/** Failures from before anything was sent: no address, no route, no connection. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT']);
/** Discord's SUPPRESS_EMBEDS, and SUPPRESS_NOTIFICATIONS in quiet hours (shared/bot-discord.ts, which the kit has not). */
const NO_EMBEDS = 1 << 2; const SILENT = 1 << 12;
const codeOf = (error: unknown): string => { const cause = (error as { cause?: { code?: unknown; errors?: { code?: unknown }[] } } | null)?.cause; const code = cause?.code ?? cause?.errors?.[0]?.code; return typeof code === 'string' ? code : ''; };
const clock = (at: Date) => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/** Posts the notice of a run that ended at `ended`; null when there is nothing to say. Never throws. */
export async function postNotice(notice: RunnerNotice, ok: boolean, ended: Date, options: NoticeOptions = {}): Promise<NoticeResult | null> {
  const text = ok ? notice.done : notice.failed; if (!text || typeof notice.url !== 'string') return null;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); })); const ask = options.fetch ?? fetch;
  const content = `${text} (while Trace was closed, ${clock(ended)})`.slice(0, 2000);
  for (let attempt = 0; ; attempt++) {
    const flags = NO_EMBEDS | (inQuietHours(notice.quiet, options.now?.() ?? new Date()) ? SILENT : 0); let wait = NOTICE_WAITS_MS[attempt];
    try {
      const response = await ask(`${notice.url}?wait=true`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content, allowed_mentions: { parse: [] }, flags }), redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs ?? 15_000) });
      void response.body?.cancel().catch(() => {});
      if (response.ok) return 'sent';
      if (response.status === 401 || response.status === 404) return 'gone';
      if (response.status >= 500) return 'unsure';
      if (response.status !== 429) return 'failed';
      const after = Number(response.headers.get('retry-after')); if (after > 0) wait = wait && Math.min(LONGEST_WAIT_MS, after * 1000);
    } catch (error) { if (!NOT_SENT.has(codeOf(error))) return 'unsure'; }
    if (!wait) return 'failed';
    await sleep(wait); if (options.stop?.()) return 'failed';
  }
}
