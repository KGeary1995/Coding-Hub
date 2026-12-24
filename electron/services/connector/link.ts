import { sign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { CONNECTOR_CALL_MS, CONNECTOR_MAX_MESSAGE, CONNECTOR_PING, CONNECTOR_PONG, CONNECTOR_PROTOCOL, CONNECTOR_SOCKET_PATH, challengeText, connectorCallMs, type RelayMessage, type TraceMessage } from '../../../shared/connector';

const id = z.string().min(1).max(100);
/** All the relay may say. It is not trusted to be right (docs/plans/trace-connector.md, section 3). */
const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('challenge'), protocol: z.number(), nonce: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }).strict(),
  z.object({ type: z.literal('ready'), now: z.number() }).strict(),
  z.object({ type: z.literal('call'), id, deadline: z.number(), grant: z.string().max(100), tool: z.string().max(100), args: z.unknown() }).strict(),
  z.object({ type: z.literal('code'), id, deadline: z.number(), code: z.string().max(16), client: z.object({ name: z.string().max(200), domain: z.string().max(253) }).strict() }).strict(),
]);
export type Asked = Extract<RelayMessage, { id: string }>;
export type Reply = { ok: true; value: unknown } | { ok: false; code: string; message: string };
const HEARTBEAT = 30_000; const SILENCE = 75_000; const CONNECT = 20_000; const SLOW_RETRY = 5 * 60_000; const MAX_SEEN = 5000; const STEADY = 60_000;
/** No question may be this far from its deadline. */
const LONGEST = connectorCallMs('wait_for_channel') + CONNECTOR_CALL_MS;

/**
 * Trace's one connection to its relay: dialled out, signed with this computer's key, kept open and made again when it
 * ends. It passes on each question once, in time; what may be answered is `Connector`'s.
 */
export class ConnectorLink {
  state: 'connecting' | 'connected' | 'problem' = 'connecting'; problem: string | null = null;
  private socket: WebSocket | null = null; private stopped = false; private failures = 0; private heard = 0; private clock = 0;
  private retry: ReturnType<typeof setTimeout> | null = null; private beat: ReturnType<typeof setInterval> | null = null; private since = 0;
  /** The ids answered, each until no question with it could still be in time. */
  private seen = new Map<string, number>();
  constructor(private origin: string, private key: KeyObject, private on: { ready: () => void; asked: (message: Asked) => Promise<Reply> | Reply }) { this.connect(); }

  say(message: TraceMessage) { if (this.state === 'connected' && this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message)); }
  /** After sleep, or when the person asks: now, rather than at the next try. */
  wake() { if (this.stopped || this.state === 'connected') return; this.failures = 0; this.connect(); }
  stop() { this.stopped = true; this.drop(); }

  private connect() {
    this.drop(); this.set('connecting', this.failures ? this.problem : null);
    // The host is the saved one, always; a WebSocket follows no redirect, and the certificate is checked as usual.
    const socket = this.socket = new WebSocket(this.origin.replace(/^http/, 'ws') + CONNECTOR_SOCKET_PATH); let answered = false;
    const late = setTimeout(() => { if (this.socket === socket && this.state !== 'connected') this.ended(socket, null); }, CONNECT);
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return; this.heard = Date.now(); if (data === CONNECTOR_PONG) return;
      if (typeof data !== 'string' || data.length > CONNECTOR_MAX_MESSAGE) return this.ended(socket, null);
      let message: RelayMessage; try { message = messageSchema.parse(JSON.parse(data)); } catch { return this.ended(socket, null); }
      if (message.type === 'challenge') {
        if (answered) return this.ended(socket, null); answered = true;
        socket.send(JSON.stringify({ type: 'answer', protocol: CONNECTOR_PROTOCOL, signature: sign(null, Buffer.from(challengeText(new URL(this.origin).host, message.nonce)), this.key).toString('base64') } satisfies TraceMessage));
      } else if (message.type === 'ready') {
        if (!answered || this.state === 'connected') return this.ended(socket, null);
        clearTimeout(late); this.since = Date.now(); this.clock = message.now - Date.now(); this.set('connected', null); this.on.ready();
        this.beat = setInterval(() => { if (Date.now() - this.heard > SILENCE) this.ended(socket, null); else try { socket.send(CONNECTOR_PING); } catch { this.ended(socket, null); } }, HEARTBEAT); this.beat.unref?.();
      } else if (this.state !== 'connected') this.ended(socket, null); else void this.answer(message);
    };
    socket.onclose = ({ code }) => { clearTimeout(late); this.ended(socket, code); }; socket.onerror = () => { /* `close` follows. */ };
  }

  private async answer(message: Asked) {
    const reply = (answer: Reply) => { const text = JSON.stringify({ type: 'result', id: message.id, ...answer }); this.say(text.length > CONNECTOR_MAX_MESSAGE ? { type: 'result', id: message.id, ok: false, code: 'TOO_LARGE', message: 'The answer is too large.' } : { type: 'result', id: message.id, ...answer }); };
    // Once, and in time: a question held back or sent again is not answered, whatever it asks.
    const left = message.deadline - (Date.now() + this.clock); if (this.seen.has(message.id) || left <= 0 || left > Math.min(LONGEST, (message.type === 'call' ? connectorCallMs(message.tool) : CONNECTOR_CALL_MS) + CONNECTOR_CALL_MS)) return reply({ ok: false, code: 'LATE', message: 'That request came too late.' });
    // Never forgotten early to make room: a question could then be asked twice.
    if (this.seen.size >= MAX_SEEN) { const now = Date.now(); for (const [id, until] of this.seen) if (until < now) this.seen.delete(id); if (this.seen.size >= MAX_SEEN) return reply({ ok: false, code: 'BUSY', message: 'Too many requests. Wait a minute.' }); }
    this.seen.set(message.id, Date.now() + LONGEST);
    let answer: Reply; try { answer = await this.on.asked(message); } catch { answer = { ok: false, code: 'FAILED', message: 'Trace could not answer.' }; }
    reply(answer);
  }

  private ended(socket: WebSocket, code: number | null) {
    // A connection that held counts as good; one that ends as soon as it is made is tried ever less often.
    if (this.socket !== socket) return; if (this.state === 'connected' && Date.now() - this.since > STEADY) this.failures = 0; this.drop(); if (this.stopped) return; this.failures++;
    // Another Trace with this key took over: taking it back would make the two fight.
    if (code === 4000) return this.set('problem', 'Another copy of Trace uses this connector now. Turn it off and on here to take it back.');
    const problem = code === 4003 ? 'The relay was set up for another computer. Publish it again with the key shown here.' : code === 4001 ? 'The relay and Trace do not match. Publish the relay again.' : null;
    const wait = problem ? SLOW_RETRY : Math.min(60_000, 1000 * 2 ** Math.min(this.failures - 1, 6)) * (0.75 + Math.random() / 2);
    this.set(problem || this.failures >= 3 ? 'problem' : 'connecting', problem ?? (this.failures >= 3 ? 'The relay cannot be reached. Check its address and this computer’s connection. Trace keeps trying.' : null));
    this.retry = setTimeout(() => this.connect(), wait); this.retry.unref?.();
  }
  private drop() { if (this.retry) clearTimeout(this.retry); if (this.beat) clearInterval(this.beat); this.retry = this.beat = null; const socket = this.socket; this.socket = null; try { socket?.close(); } catch { /* Not open yet. */ } }
  private set(state: ConnectorLink['state'], problem: string | null) { this.state = state; this.problem = problem; }
}
