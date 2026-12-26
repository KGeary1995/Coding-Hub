import { HubError } from '../cli/engine-adapter';
import { keyIdOf } from './sealed-notes';

/** How long the question stands on the computer that has the key, and how long a no there holds for the computer that asked. */
export const ASK_MS = 2 * 60_000; export const REFUSED_MS = 10 * 60_000;

/**
 * This computer's question before its key for the encrypted notes goes to a linked one (the owner, 2026-12-26). It is
 * answered here, never on the computer that asks: one question at a time, so nobody presses through a pile of them.
 */
export class KeyAsks {
  private open = false; private refused = new Map<string, number>();
  constructor(private show: (computer: string, signal: AbortSignal) => Promise<boolean>, private now: () => number = Date.now) {}
  /** Returns only after a yes. `gone`: the computer that asked stopped waiting, which closes the question. */
  async ask(from: { id: string; name: string }, here: string, gone: AbortSignal): Promise<void> {
    const until = this.refused.get(from.id) ?? 0; if (until > this.now()) throw new HubError('MEMORY_KEY_REFUSED', `${here} was told not to give the key. Ask again in ${Math.ceil((until - this.now()) / 60_000)} min.`);
    if (this.open) throw new HubError('MEMORY_KEY_ASKING', `${here} is already asking whether to give a key. Answer it there first.`);
    this.open = true; const late = AbortSignal.timeout(ASK_MS); const signal = AbortSignal.any([gone, late]);
    try {
      const yes = await this.show(from.name, signal);
      // A question that closed by itself is no answer, whatever the dialog returned.
      if (signal.aborted) throw new HubError('MEMORY_KEY_UNANSWERED', `Nobody answered on ${here} within 2 minutes.`);
      if (!yes) { this.refused.set(from.id, this.now() + REFUSED_MS); throw new HubError('MEMORY_KEY_REFUSED', `${here} was told not to give the key.`); }
    } finally { this.open = false; }
  }
}

/** The key `id` from the first of the linked computers that gives it. All are asked at once, since each waits for a person; the others' questions then close. */
export async function firstKey(computers: { id: string; name: string }[], id: string, ask: (computer: string, signal: AbortSignal) => Promise<Buffer>): Promise<Buffer> {
  if (!computers.length) throw new HubError('MEMORY_KEY_NONE', 'No other computer is linked here. Enter the recovery code instead.');
  const done = new AbortController();
  try {
    return await Promise.any(computers.map(async (computer) => {
      const key = await ask(computer.id, done.signal).catch((error: unknown) => { throw error instanceof HubError ? error : new HubError('LINK_FAILED', `${computer.name} did not answer.`); });
      if (keyIdOf(key) !== id) throw new HubError('MEMORY_KEY_WRONG', `${computer.name} sent another key, so it was not used.`); return key;
    }));
  } catch (error) {
    const said = error instanceof AggregateError ? error.errors.map((each: Error) => each.message) : ['No computer answered.'];
    throw new HubError('MEMORY_KEY_NONE', `${said.join(' ')} You can also enter the recovery code.`);
  } finally { done.abort(); }
}
