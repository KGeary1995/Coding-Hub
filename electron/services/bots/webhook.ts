import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed webhooks for bot routines (docs/bots.md, section 5.3): `X-Trace-Signature: sha256=<hex HMAC-SHA256 of
 * "<timestamp>.<raw body>">` with the routine's secret, and `X-Trace-Timestamp` in Unix seconds within 5 minutes of now.
 * A signature seen in the last 10 minutes is a duplicate; 30 requests a minute per routine and 120 in all are taken.
 */
export const WEBHOOK_BODY = 64 * 1024; export const WEBHOOK_SKEW_MS = 5 * 60_000; const DUPLICATE_MS = 10 * 60_000;
const PER_ROUTINE = 30; const IN_ALL = 120;

export function sign(secret: string, timestamp: string, body: Buffer): string { return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`; }
export function signatureMatches(secret: string, timestamp: string, body: Buffer, given: string): boolean {
  const expected = Buffer.from(sign(secret, timestamp, body)); const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export type WebhookVerdict = { status: 200; duplicate: boolean } | { status: 401 | 429 };
/** Checks one request: rate first (so a flood costs no HMAC), then the timestamp and the signature, then duplicates. */
export class WebhookGate {
  private recent = new Map<string, number>(); private hits = new Map<string, number[]>(); private all: number[] = [];
  constructor(private now = () => Date.now()) {}
  check(routineId: string, secret: string | null, timestamp: string | undefined, signature: string | undefined, body: Buffer): WebhookVerdict {
    const now = this.now(); const minute = now - 60_000;
    this.all = this.all.filter((at) => at > minute); const mine = (this.hits.get(routineId) ?? []).filter((at) => at > minute);
    if (this.all.length >= IN_ALL || mine.length >= PER_ROUTINE) return { status: 429 };
    this.all.push(now); mine.push(now); this.hits.set(routineId, mine);
    // Unknown, paused or badly signed: the same answer, so the route does not tell which routines exist.
    if (!secret || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || Math.abs(now - Number(timestamp) * 1000) > WEBHOOK_SKEW_MS || !signatureMatches(secret, timestamp, body, signature)) return { status: 401 };
    for (const [key, at] of this.recent) if (at < now - DUPLICATE_MS) this.recent.delete(key);
    const key = `${routineId}:${signature}`; if (this.recent.has(key)) return { status: 200, duplicate: true };
    this.recent.set(key, now); return { status: 200, duplicate: false };
  }
}
