import { GATEWAY_VERSION } from '../../../../shared/bot-discord';

/**
 * Discord's Gateway for one bot (docs/bots.md, section 18), on Node's own WebSocket (Electron 44's Node 24 has it; no
 * library): Hello, then the first heartbeat after `heartbeat_interval × a random fraction` and one each interval after; a
 * heartbeat not acknowledged by the next one means a dead ("zombie") connection, closed with 4000 (not 1000 or 1001, which
 * would end the session) and resumed. Identify with the bot's intents, Resume at `resume_gateway_url` with the session and
 * last sequence, Reconnect (op 7) and Invalid Session (op 9: resumable or not), close codes after which Discord says not to
 * reconnect (4004 a bad token, 4014 Message Content Intent off, and the rest of 4010 to 4014), and an exponential backoff
 * with jitter otherwise. One connection at a time: a new one is opened only once the last is let go, and a let-go socket's
 * events are ignored.
 */
export const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6, RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11 } as const;
/** Close codes Discord marks "reconnect: false", and what the person can do. */
export const FATAL_CLOSES: Record<number, string> = {
  4004: 'Discord did not accept the bot token. Replace it in Settings → Discord (Reset Token in the Developer Portal, then Copy).',
  4010: 'Discord refused the connection (invalid shard).', 4011: 'Discord asks this bot to use shards, which Trace does not do (it is in too many servers).',
  4012: 'Discord refused Trace’s Gateway version. Update Trace.', 4013: 'Discord refused the intents Trace asked for. Update Trace.',
  4014: 'Discord refused to send message content. In the Developer Portal, open your Trace app → Bot, turn on Message Content Intent, save, then choose Try again.',
};
/** Close codes after which the session cannot be resumed: a new one is identified. */
const FRESH_AFTER = new Set([4003, 4007, 4009]);
export interface GatewayPayload { op: number; d?: unknown; s?: number | null; t?: string | null }
export interface GatewayHost {
  token(): string | null; intents: number;
  /** The Gateway's address from GET /gateway/bot. */
  url(): string;
  dispatch(event: string, data: unknown): void;
  /** `ready`: identified or resumed; `connecting`; `away`: the connection was lost, and Trace tries again (`detail` why). */
  state(state: 'connecting' | 'ready' | 'away', detail?: string): void;
  /** Discord said not to reconnect, or a session may not be started now: stopped until `start` is called again. */
  fatal(code: number, message: string): void;
  /** Whether a new session may be identified now (the day's count), counting it; or why not. */
  identify(): string | null;
  /** Whether a Gateway address READY gives for resuming may be used (wss on discord.gg); none: any. */
  allowed?(url: string): boolean;
}
export interface GatewayOptions { WebSocket?: typeof WebSocket; random?: () => number; backoff?: (attempt: number) => number; invalidWait?: () => number; /** How long to wait for Hello after connecting. */ helloMs?: number }
/** Resumes tried in a row without RESUMED before the session is dropped and a new one identified. */
export const MAX_RESUMES = 3; export const HELLO_MS = 20_000;
/** 1 s, 2 s, 4 s … up to 5 minutes, each between half and all of it (jitter), so many clients never return at once. */
export const backoffMs = (attempt: number, random = Math.random) => Math.min(300_000, 1000 * 2 ** attempt) * (0.5 + random() / 2);

export class DiscordGateway {
  private socket: WebSocket | null = null; private stopped = true; private attempt = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null; private firstBeat: ReturnType<typeof setTimeout> | null = null; private retry: ReturnType<typeof setTimeout> | null = null;
  private acked = true; private seq: number | null = null; private session: { id: string; url: string } | null = null;
  private hello: ReturnType<typeof setTimeout> | null = null; private resumes = 0;
  private ctor: typeof WebSocket; private random: () => number;
  constructor(private host: GatewayHost, private options: GatewayOptions = {}) { this.ctor = options.WebSocket ?? globalThis.WebSocket; this.random = options.random ?? Math.random; }
  get running() { return !this.stopped; }
  get open() { return this.socket !== null; }
  start() { if (!this.stopped) return; this.stopped = false; this.attempt = 0; this.connect(); }
  /** Closes with 1000, which ends the session (the bot shows offline); nothing reconnects until `start`. */
  stop() { this.stopped = true; this.session = null; this.seq = null; this.clearTimers(); this.letGo(1000); }

  private clearBeats() { if (this.heartbeat) clearInterval(this.heartbeat); if (this.firstBeat) clearTimeout(this.firstBeat); this.heartbeat = this.firstBeat = null; }
  private clearTimers() { this.clearBeats(); if (this.retry) clearTimeout(this.retry); if (this.hello) clearTimeout(this.hello); this.retry = this.hello = null; }
  /** The socket is closed and forgotten at once: its later events are ignored, so a new one never overlaps it. */
  private letGo(code: number) { const socket = this.socket; this.socket = null; if (socket) { try { socket.close(code); } catch { /* Already closed. */ } } }
  private send(payload: GatewayPayload) { try { this.socket?.send(JSON.stringify(payload)); } catch { /* Closing: the close handler reconnects. */ } }
  private connect() {
    if (this.stopped) return; this.clearTimers(); this.letGo(4000);
    const base = this.session?.url ?? this.host.url(); const url = `${base.replace(/\/+$/, '')}/?v=${GATEWAY_VERSION}&encoding=json`;
    this.host.state('connecting');
    let socket: WebSocket; try { socket = new this.ctor(url); } catch { this.again('Trace could not open a connection to Discord.'); return; }
    this.socket = socket; this.acked = true;
    // No Hello in time: the connection is let go and tried again, with the backoff.
    this.hello = setTimeout(() => { this.hello = null; if (this.socket !== socket) return; this.letGo(4000); this.again('Discord did not answer the connection.'); }, this.options.helloMs ?? HELLO_MS);
    socket.onmessage = (event) => { if (this.socket !== socket) return; let payload: GatewayPayload; try { payload = JSON.parse(String(event.data)) as GatewayPayload; } catch { return; } this.receive(payload, socket); };
    socket.onclose = (event) => { if (this.socket !== socket) return; this.socket = null; this.closed(event.code); };
    socket.onerror = () => { /* A close follows. */ };
  }
  private receive(payload: GatewayPayload, socket: WebSocket) {
    if (typeof payload.s === 'number') this.seq = payload.s;
    if (payload.op === OP.HELLO) {
      if (this.hello) { clearTimeout(this.hello); this.hello = null; }
      // A second Hello replaces the beats of the first; a beat of a socket let go never fires (no interval is left behind).
      this.clearBeats(); const interval = Math.max(50, Number((payload.d as { heartbeat_interval?: number } | undefined)?.heartbeat_interval ?? 41_250));
      this.firstBeat = setTimeout(() => { this.firstBeat = null; if (this.socket !== socket) return; this.beat(); const beats = setInterval(() => { if (this.socket !== socket || this.heartbeat !== beats) { clearInterval(beats); return; } this.beat(); }, interval); this.heartbeat = beats; }, Math.floor(interval * this.random()));
      // Three resumes in a row that never came back RESUMED: the session is dropped, and a new one identified.
      if (this.session && this.resumes >= MAX_RESUMES) { this.session = null; this.seq = null; }
      if (this.session) { this.resumes++; this.send({ op: OP.RESUME, d: { token: this.host.token(), session_id: this.session.id, seq: this.seq } }); return; }
      const refused = this.host.identify(); if (refused) { this.stopped = true; this.clearTimers(); this.letGo(1000); this.host.fatal(0, refused); return; }
      this.send({ op: OP.IDENTIFY, d: { token: this.host.token(), intents: this.host.intents, properties: { os: process.platform, browser: 'Trace', device: 'Trace' } } });
    } else if (payload.op === OP.HEARTBEAT) this.beat(true);
    else if (payload.op === OP.HEARTBEAT_ACK) this.acked = true;
    else if (payload.op === OP.RECONNECT) this.reconnect(true);
    else if (payload.op === OP.INVALID_SESSION) {
      // d true: the session may be resumed; false (most of the time): a new one, after a short wait as Discord asks.
      if (payload.d !== true) { this.session = null; this.seq = null; }
      this.clearTimers(); this.letGo(4000); this.retry = setTimeout(() => this.connect(), this.options.invalidWait?.() ?? 1000 + Math.floor(this.random() * 4000));
    } else if (payload.op === OP.DISPATCH && payload.t) {
      // A resume address Trace does not trust (not wss on discord.gg) is not used: the next connection identifies afresh.
      if (payload.t === 'READY') { const ready = payload.d as { session_id?: string; resume_gateway_url?: string }; this.session = ready.session_id && ready.resume_gateway_url && (this.host.allowed?.(ready.resume_gateway_url) ?? true) ? { id: ready.session_id, url: ready.resume_gateway_url } : null; }
      if (payload.t === 'READY' || payload.t === 'RESUMED') { this.attempt = 0; this.resumes = 0; this.host.state('ready'); }
      this.host.dispatch(payload.t, payload.d);
    }
  }
  /** A heartbeat; the last one not acknowledged means the connection is dead: closed and resumed. `asked`: Discord asked for one (op 1). */
  private beat(asked = false) {
    if (!asked && !this.acked) { this.reconnect(true, 'Discord stopped answering.'); return; }
    this.acked = false; this.send({ op: OP.HEARTBEAT, d: this.seq });
  }
  private reconnect(resume: boolean, why?: string) {
    if (!resume) { this.session = null; this.seq = null; }
    this.clearTimers(); this.letGo(4000); if (why) this.host.state('away', why); this.connect();
  }
  private closed(code: number) {
    this.clearTimers(); if (this.stopped) return;
    const fatal = FATAL_CLOSES[code]; if (fatal) { this.stopped = true; this.session = null; this.host.fatal(code, fatal); return; }
    if (FRESH_AFTER.has(code)) { this.session = null; this.seq = null; }
    this.again(`The connection to Discord closed (${code}).`);
  }
  private again(why: string) {
    this.host.state('away', why); const wait = this.options.backoff?.(this.attempt) ?? backoffMs(this.attempt, this.random); this.attempt++;
    this.retry = setTimeout(() => this.connect(), wait); (this.retry as { unref?: () => void }).unref?.();
  }
}
