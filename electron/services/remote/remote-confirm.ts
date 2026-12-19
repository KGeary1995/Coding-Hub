import { createHash, randomBytes } from 'node:crypto';
import { HubError } from '../cli/engine-adapter';
import type { RemoteAsk } from '../../../shared/remote-repository';

/** How long a person has to say yes on their device: long enough to read a diff, short enough that a forgotten question dies. */
export const CONFIRM_TTL_MS = 2 * 60_000;
/** The questions outstanding at once, across devices; the oldest goes first. */
const MAX_OUTSTANDING = 64;
const WORDS = 'Ask again to see what it would do now.';

/** JSON with its keys in order, so the same inputs always make the same text. */
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value) ?? 'null';
const digest = (device: string, action: string, inputs: unknown) => createHash('sha256').update(canonical([device, action, inputs])).digest('hex');

interface Pending { bound: string; state: string; expires: number }

/**
 * The confirmation a phone or a linked computer gives in place of the computer's pop-up (docs/architecture.md, "Remote
 * confirmations"). A write that the window confirms in a native dialog is done in two requests: `ask` says what the computer is about
 * to do and hands back a token; the person says yes on their own screen; the second request carries the token, and `take` accepts
 * it only for the same device, the same action and the same inputs, once, and before it expires. `state` is whatever the action
 * compares again just before it acts (a repository's revision, a profile's text): `take` gives it back, and the action refuses if
 * it no longer matches. A token lives in memory only, so a restart of Trace voids every question.
 */
export class RemoteConfirmations {
  private pending = new Map<string, Pending>();
  constructor(private now: () => number = Date.now, private ttl = CONFIRM_TTL_MS) {}

  /** `words`: what the device shows (a title, the detail, and the button's label). The caller has already refused a device that may not steer. */
  ask(device: string, action: string, inputs: unknown, words: { title: string; detail: string; confirm: string }, state = ''): RemoteAsk {
    this.sweep();
    while (this.pending.size >= MAX_OUTSTANDING) this.pending.delete(this.pending.keys().next().value as string);
    const token = randomBytes(32).toString('hex'); const expires = this.now() + this.ttl;
    this.pending.set(token, { bound: digest(device, action, inputs), state, expires });
    return { token, ...words, expiresAt: new Date(expires).toISOString() };
  }

  /** The state the question was asked with, once; refuses a token that is unknown, used, expired, or for another device, action or inputs (which also uses it up). */
  take(device: string, action: string, inputs: unknown, token: string): string {
    const found = typeof token === 'string' ? this.pending.get(token) : undefined;
    if (!found) throw new HubError('CONFIRM_UNKNOWN', `That confirmation is no longer valid. ${WORDS}`);
    this.pending.delete(token);
    if (found.expires <= this.now()) throw new HubError('CONFIRM_EXPIRED', `That confirmation timed out. ${WORDS}`);
    if (found.bound !== digest(device, action, inputs)) throw new HubError('CONFIRM_MISMATCH', `That confirmation was for something else. ${WORDS}`);
    this.sweep(); return found.state;
  }

  get outstanding() { this.sweep(); return this.pending.size; }
  private sweep() { const now = this.now(); for (const [token, item] of this.pending) if (item.expires <= now) this.pending.delete(token); }
}
