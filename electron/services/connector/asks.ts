import { randomUUID } from 'node:crypto';
import { CONNECTOR_ASK_MS, type ConnectorAsk } from '../../../shared/connector';
import { HubError } from '../cli/engine-adapter';

const KEPT_MS = 30 * 60_000; const MAX_KEPT = 200;
/** Why something may not be done, in words an assistant may read. */
export class Refusal extends HubError {}
/** Other errors of Trace's whose words are fixed. Any other can quote an agent's output, with its folders and keys, so an assistant is only told that it failed. */
const PLAIN = ['REMOTE_NO_WINDOW', 'REMOTE_CONTROL_TIMEOUT', 'CHAT_BUSY', 'CHANNEL_TOOLS_STOPPED', 'STALE_SESSION', 'SESSION_STOPPING', 'CONNECTOR_OPEN'];
/** What became of a request, in the words the assistant gets. */
export type AskState = 'waiting for the person' | 'under way' | 'done' | 'failed' | 'declined' | 'expired' | 'withdrawn';
/** One thing an assistant asked to do. `act` carries it out, looking again at whether it may, and says how it went. */
export interface Ask {
  id: string; assistant: string; state: AskState; detail: string; /** Why it failed, for the person alone. */ why: string; shown: ConnectorAsk; same: string; ended: number;
  act: (ask: Ask) => Promise<string>; /** Carried out on the person's standing yes, not one to this. */ unasked: boolean; timer: ReturnType<typeof setTimeout> | null; waiting: Set<() => void>;
  /** The channel it made or acted on. */ sessionId: string | null;
}

/**
 * What the assistants asked to do, in memory only, so a restart of Trace ends every question. Each is bound to what the
 * person was shown, decided once, and carried out at most once. Only the window or a phone allowed to steer decides
 * (main.ts, remote-server.ts): nothing the relay or an agent sends reaches `decide`.
 */
export class ConnectorAsks {
  private asks = new Map<string, Ask>();
  constructor(private changed: () => void, private ended: (ask: Ask, result: string) => void) {}

  /** What waits for the person, oldest first. */
  open() { return this.waiting().map((ask) => ask.shown); }
  openOf(assistant: string) { return this.waiting().filter((ask) => ask.assistant === assistant); }
  /** By the clock too, not only its timer, which may not have run while the computer slept. */
  private waiting() { return [...this.asks.values()].filter((ask) => ask.state === 'waiting for the person' && Date.parse(ask.shown.expiresAt) > Date.now()); }
  of(assistant: string, id: string) { const ask = this.asks.get(id); return ask?.assistant === assistant ? ask : null; }

  /** `yes`: the person has said so already ("Don't ask me"), so it is carried out at once. */
  add(from: { assistant: string; shown: Omit<ConnectorAsk, 'id' | 'at' | 'expiresAt'>; same: string; sessionId: string | null; act: Ask['act'] }, yes: boolean): Ask {
    const now = Date.now(); for (const [id, ask] of this.asks) if (ask.ended && (ask.ended < now - KEPT_MS || this.asks.size >= MAX_KEPT)) this.asks.delete(id);
    const id = randomUUID(); const ask: Ask = { ...from, id, unasked: yes, state: 'waiting for the person', detail: '', why: '', ended: 0, timer: null, waiting: new Set(), shown: { ...from.shown, id, at: new Date(now).toISOString(), expiresAt: new Date(now + CONNECTOR_ASK_MS).toISOString() } };
    this.asks.set(id, ask);
    if (yes) void this.run(ask); else { ask.timer = setTimeout(() => this.expire(ask), CONNECTOR_ASK_MS); ask.timer.unref?.(); this.changed(); }
    return ask;
  }
  /** The person's answer; says why when what they allowed could not be done. */
  async decide(id: string, allow: boolean) {
    const ask = this.asks.get(id); if (ask?.state === 'waiting for the person' && Date.parse(ask.shown.expiresAt) <= Date.now()) this.expire(ask);
    if (!ask || ask.state !== 'waiting for the person') throw new HubError('CONNECTOR_ASK', 'That request is over: it was answered already, or its 10 minutes passed.');
    if (!allow) return this.end(ask, 'declined', 'The person said no. Do not ask for the same again unless they tell you to.', 'declined');
    await this.run(ask); if ((ask.state as AskState) === 'failed') throw new HubError('CONNECTOR_ASK_FAILED', ask.why);
  }
  /** Resolves when it changes, or after `seconds`. */
  async wait(ask: Ask, seconds: number, over: (state: AskState) => boolean) {
    if (over(ask.state)) return;
    await new Promise<void>((resolve) => { const done = () => { clearTimeout(timer); ask.waiting.delete(look); resolve(); }; const look = () => { if (over(ask.state)) done(); }; const timer = setTimeout(done, seconds * 1000); ask.waiting.add(look); });
  }
  /** Paused, disconnected or removed: what still waited is not done. */
  withdraw(assistant?: string) { for (const ask of this.asks.values()) if (ask.state === 'waiting for the person' && (!assistant || ask.assistant === assistant)) this.end(ask, 'withdrawn', 'The connection was paused or ended before the person answered. Nothing was done.', 'withdrawn'); }
  private expire(ask: Ask) { this.end(ask, 'expired', 'The person did not answer within 10 minutes. Nothing was done.', 'expired'); }

  private async run(ask: Ask) {
    if (ask.timer) clearTimeout(ask.timer); ask.timer = null; ask.state = 'under way'; this.changed(); this.tell(ask);
    let detail: string; let state: AskState = 'done'; try { detail = await ask.act(ask); } catch (error) { state = 'failed'; ask.why = error instanceof HubError ? error.message : 'Trace could not do that.'; detail = error instanceof Refusal || (error instanceof HubError && PLAIN.includes(error.code)) ? error.message : 'Trace could not do that. The channel on the computer may say why.'; }
    this.end(ask, state, detail, state === 'done' && ask.unasked ? 'unasked' : state);
  }
  private end(ask: Ask, state: AskState, detail: string, result: string) { if (ask.timer) clearTimeout(ask.timer); ask.timer = null; ask.state = state; ask.detail = detail; ask.ended = Date.now(); this.tell(ask); this.ended(ask, result); this.changed(); }
  private tell(ask: Ask) { for (const look of [...ask.waiting]) look(); }
}
