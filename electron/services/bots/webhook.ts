import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed webhooks for bot routines (docs/bots.md, section 5.3): `X-Trace-Signature: sha256=<hex HMAC-SHA256 of
 * "<timestamp>.<raw body>">` with the routine's secret, and `X-Trace-Timestamp` in Unix seconds within 5 minutes of now.
 * A signature seen in the last 10 minutes is a duplicate (also after a restart); 30 signed requests a minute per routine
 * and 120 in all are taken, and 600 requests of any kind.
 */
export const WEBHOOK_BODY = 64 * 1024; export const WEBHOOK_SKEW_MS = 5 * 60_000; const DUPLICATE_MS = 10 * 60_000;
const PER_ROUTINE = 30; const IN_ALL = 120;

export function sign(secret: string, timestamp: string, body: Buffer): string { return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`; }
export function signatureMatches(secret: string, timestamp: string, body: Buffer, given: string): boolean {
  const expected = Buffer.from(sign(secret, timestamp, body)); const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export type WebhookVerdict = { status: 200; duplicate: boolean } | { status: 401 | 429 };
/** Requests of any kind a minute, before anything is read from disk: a flood costs no reads and no HMACs past it. */
const ANY = 600;
/** Where the signatures seen are kept, so a restart inside the 5-minute window does not take a replay (service.ts keeps them in Trace's storage). */
export interface SeenStore { load(): Record<string, number>; save(seen: Record<string, number>): void }
/**
 * Checks requests: `admit` first (a cap on every request, before the routine's secret is read from disk), then `check`:
 * the signature and timestamp, then the rate limits, which count only signed requests (so unsigned ones cannot use up a
 * routine's 30 a minute), then duplicates, remembered across restarts in `seen`.
 */
export class WebhookGate {
  private recent: Map<string, number>; private hits = new Map<string, number[]>(); private all: number[] = []; private any: number[] = [];
  constructor(private now = () => Date.now(), private seen?: SeenStore) {
    let kept: Record<string, number> = {}; try { kept = seen?.load() ?? {}; } catch { /* Unreadable: none kept. */ }
    this.recent = new Map(Object.entries(kept).filter(([, at]) => typeof at === 'number' && at > this.now() - DUPLICATE_MS));
  }
  admit(): boolean {
    const minute = this.now() - 60_000; this.any = this.any.filter((at) => at > minute);
    if (this.any.length >= ANY) return false; this.any.push(this.now()); return true;
  }
  check(routineId: string, secret: string | null, timestamp: string | undefined, signature: string | undefined, body: Buffer): WebhookVerdict {
    const now = this.now(); const minute = now - 60_000;
    // Unknown, paused or badly signed: the same answer, so the route does not tell which routines exist.
    if (!secret || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || !/^sha256=[0-9a-f]{64}$/.test(signature) || Math.abs(now - Number(timestamp) * 1000) > WEBHOOK_SKEW_MS || !signatureMatches(secret, timestamp, body, signature)) return { status: 401 };
    this.all = this.all.filter((at) => at > minute); const mine = (this.hits.get(routineId) ?? []).filter((at) => at > minute);
    for (const [key, list] of this.hits) if (key !== routineId && !list.some((at) => at > minute)) this.hits.delete(key);
    if (this.all.length >= IN_ALL || mine.length >= PER_ROUTINE) { this.hits.set(routineId, mine); return { status: 429 }; }
    this.all.push(now); mine.push(now); this.hits.set(routineId, mine);
    for (const [key, at] of this.recent) if (at < now - DUPLICATE_MS) this.recent.delete(key);
    const key = `${routineId}:${signature}`; if (this.recent.has(key)) return { status: 200, duplicate: true };
    this.recent.set(key, now); try { this.seen?.save(Object.fromEntries(this.recent)); } catch { /* Storage unwritable: remembered until Trace quits. */ }
    return { status: 200, duplicate: false };
  }
}
