import { DurableObject } from 'cloudflare:workers';
import { CONNECTOR_CALL_MS, CONNECTOR_CHALLENGE_MS, CONNECTOR_MAX_MESSAGE, CONNECTOR_PING, CONNECTOR_PONG, CONNECTOR_PROTOCOL, CONNECTOR_WINDOW_MS, challengeText, connectorCallMs, type ConnectorClient, type RelayMessage, type TraceMessage } from '../../shared/connector';

export interface Env { RELAY: DurableObjectNamespace<Relay>; TRACE_PUBLIC_KEY: string; SIGN_IN_LIMIT: RateLimit; CALL_LIMIT: RateLimit; OAUTH_KV: KVNamespace }
/** What a call came to: Trace's answer, its refusal, or why there was none. */
export type Answer = { ok: true; value: unknown } | { ok: false; code: string; message: string };
/** Kept with the socket, so it outlives the object's sleep and ends with the connection. `asked`: when the challenge was sent. */
interface Link { state: 'asked' | 'checking' | 'ready'; host: string; nonce: string; asked: number; windowUntil: number }
/** The object as the Worker calls it: Cloudflare's own type for that loses track of `unknown` values. */
export type RelayCalls = Pick<Relay, 'fetch' | 'windowOpen' | 'call' | 'code' | 'kvGet' | 'kvPut' | 'kvDelete' | 'kvList'>;
export interface KvPage { keys: { name: string; expiration?: number; metadata?: unknown }[]; cursor?: string }

/** Connections that have not answered the challenge yet: strangers' too, so only a few are kept. */
const MAX_ASKED = 4;
/** Sign-in records: far more than one person's assistants need. */
const MAX_RECORDS = 2000;
const OFFLINE: Answer = { ok: false, code: 'OFFLINE', message: 'Trace cannot be reached. It may be closed, or the computer asleep or offline.' };
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const bytes = (text: string) => Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

/**
 * The one meeting point: Trace's connection, and the sign-in library's records. It decides nothing about channels and
 * keeps no call. The records live here rather than in Workers KV because this storage is consistent (a code is used
 * once, a revoked sign-in is gone at once) and its free daily allowance is larger.
 */
export class Relay extends DurableObject<Env> {
  private waiting = new Map<string, (answer: Answer) => void>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, value TEXT NOT NULL, metadata TEXT, expires INTEGER)');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(CONNECTOR_PING, CONNECTOR_PONG));
  }

  // --- Trace's connection

  /** A program asks to be the computer: it gets a challenge, and nothing else until it has answered. */
  override async fetch(request: Request): Promise<Response> {
    const asked = this.links('asked', 'checking'); for (const [socket] of asked.slice(0, Math.max(0, asked.length - MAX_ASKED + 1))) socket.close(1008, 'Too many connections.');
    const { 0: client, 1: server } = new WebSocketPair(); this.ctx.acceptWebSocket(server);
    const link: Link = { state: 'asked', host: new URL(request.url).host, nonce: base64(crypto.getRandomValues(new Uint8Array(32))), asked: Date.now(), windowUntil: 0 };
    server.serializeAttachment(link); this.send(server, { type: 'challenge', protocol: CONNECTOR_PROTOCOL, nonce: link.nonce });
    await this.ctx.storage.setAlarm(Date.now() + CONNECTOR_CHALLENGE_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Connections that never answered go. */
  override async alarm() {
    const now = Date.now(); let next = Infinity;
    for (const [socket, link] of this.links('asked', 'checking')) if (now - link.asked >= CONNECTOR_CHALLENGE_MS) socket.close(1008, 'No answer.'); else next = Math.min(next, link.asked + CONNECTOR_CHALLENGE_MS);
    if (next < Infinity) await this.ctx.storage.setAlarm(next);
  }

  override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    const link = socket.deserializeAttachment() as Link | null;
    if (!link || typeof data !== 'string') return socket.close(1003, 'Not understood.');
    if (data.length > CONNECTOR_MAX_MESSAGE) return socket.close(1009, 'Too large.');
    let message: TraceMessage; try { message = JSON.parse(data) as TraceMessage; } catch { return socket.close(1003, 'Not understood.'); }
    if (link.state !== 'ready') {
      // One answer, once: `checking` is set before anything is waited for.
      if (link.state !== 'asked' || message?.type !== 'answer' || Date.now() - link.asked > CONNECTOR_CHALLENGE_MS) return socket.close(1008, 'Refused.');
      socket.serializeAttachment({ ...link, state: 'checking' } satisfies Link);
      if (message.protocol !== CONNECTOR_PROTOCOL) return socket.close(4001, 'This relay and Trace do not match. Update the relay.');
      if (!await this.signed(link, message.signature)) return socket.close(4003, 'This is not the computer this relay was set up for.');
      // The newer connection with the right key takes over.
      for (const [other] of this.links('ready')) other.close(4000, 'Replaced by a newer connection.');
      this.fail(); socket.serializeAttachment({ ...link, state: 'ready' } satisfies Link);
      return this.send(socket, { type: 'ready', now: Date.now() });
    }
    switch (message?.type) {
      case 'window': socket.serializeAttachment({ ...link, windowUntil: message.open === true ? Date.now() + CONNECTOR_WINDOW_MS : 0 } satisfies Link); return;
      case 'grants': if (Array.isArray(message.ids)) this.keepGrants(new Set(message.ids)); return;
      case 'result': {
        const done = this.waiting.get(message.id); if (!done) return;
        done(message.ok === true ? { ok: true, value: message.value } : { ok: false, code: String(message.code), message: String(message.message) }); return;
      }
      default: socket.close(1003, 'Not understood.');
    }
  }

  override async webSocketClose(socket: WebSocket) { this.gone(socket); }
  override async webSocketError(socket: WebSocket) { this.gone(socket); }

  private gone(socket: WebSocket) { const link = socket.deserializeAttachment() as Link | null; try { socket.close(); } catch { /* Closed already. */ } if (link?.state === 'ready' && !this.links('ready').some(([other]) => other !== socket)) this.fail(); }
  private fail() { for (const done of [...this.waiting.values()]) done(OFFLINE); }
  private links(...states: Link['state'][]) { return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).map((socket) => [socket, socket.deserializeAttachment() as Link] as const).filter(([, link]) => link && states.includes(link.state)).sort((a, b) => a[1].asked - b[1].asked); }
  private send(socket: WebSocket, message: RelayMessage) { socket.send(JSON.stringify(message)); }
  private async signed(link: Link, signature: unknown) {
    try {
      if (typeof signature !== 'string' || !this.env.TRACE_PUBLIC_KEY) return false;
      const key = await crypto.subtle.importKey('raw', bytes(this.env.TRACE_PUBLIC_KEY), 'Ed25519', false, ['verify']);
      return await crypto.subtle.verify('Ed25519', key, bytes(signature), new TextEncoder().encode(challengeText(link.host, link.nonce)));
    } catch { return false; }
  }

  // --- What the Worker asks

  /** Whether the person has "Connect an assistant" open in Trace right now. */
  async windowOpen() { return this.links('ready').some(([, link]) => link.windowUntil > Date.now()); }
  call(grant: string, tool: string, args: unknown) { return this.ask((id, deadline) => ({ type: 'call', id, deadline, grant, tool, args }), connectorCallMs(tool)); }
  /** Trace checks the code, counts the tries and names the new grant; the relay only carries it. */
  async code(code: string, client: ConnectorClient): Promise<Answer> { return await this.windowOpen() ? this.ask((id, deadline) => ({ type: 'code', id, deadline, code, client })) : { ok: false, code: 'CLOSED', message: 'Sign-in is closed.' }; }

  private ask(build: (id: string, deadline: number) => RelayMessage, time = CONNECTOR_CALL_MS): Promise<Answer> {
    const socket = this.links('ready').at(-1)?.[0]; if (!socket) return Promise.resolve(OFFLINE);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const done = (answer: Answer) => { clearTimeout(timer); this.waiting.delete(id); resolve(answer); };
      const timer = setTimeout(() => done({ ok: false, code: 'TIMEOUT', message: 'Trace did not answer in time.' }), time);
      this.waiting.set(id, done);
      try { this.send(socket, build(id, Date.now() + time)); } catch { done(OFFLINE); }
    });
  }

  // --- The sign-in library's records (store.ts)

  async kvGet(key: string) { return this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM records WHERE key = ? AND (expires IS NULL OR expires > ?)', key, seconds()).toArray()[0]?.value ?? null; }
  async kvPut(key: string, value: string, metadata: string | null, expires: number | null) {
    const sql = this.ctx.storage.sql; sql.exec('DELETE FROM records WHERE expires <= ?', seconds());
    if (sql.exec<{ count: number }>('SELECT count(*) AS count FROM records').one().count >= MAX_RECORDS) throw new Error('The relay holds too many sign-in records.');
    sql.exec('INSERT OR REPLACE INTO records (key, value, metadata, expires) VALUES (?, ?, ?, ?)', key, value, metadata, expires);
  }
  async kvDelete(key: string) { this.ctx.storage.sql.exec('DELETE FROM records WHERE key = ?', key); }
  async kvList(prefix: string, limit: number, cursor: string): Promise<KvPage> {
    const rows = this.ctx.storage.sql.exec<{ key: string; metadata: string | null; expires: number | null }>('SELECT key, metadata, expires FROM records WHERE key > ? AND substr(key, 1, ?) = ? AND (expires IS NULL OR expires > ?) ORDER BY key LIMIT ?', cursor, prefix.length, prefix, seconds(), limit + 1).toArray();
    return { keys: rows.slice(0, limit).map((row) => ({ name: row.key, ...(row.expires ? { expiration: row.expires } : {}), ...(row.metadata ? { metadata: JSON.parse(row.metadata) as unknown } : {}) })), ...(rows.length > limit ? { cursor: rows[limit - 1].key } : {}) };
  }

  /**
   * Ends the sign-in of every assistant Trace no longer knows (disconnected while the relay was away, or left over from a
   * sign-in that did not finish). Trace refuses them anyway; this clears them here. A grant's record names Trace's id
   * in its metadata (index.ts); its tokens are under `token:<user>:<grant>:`.
   */
  private keepGrants(known: Set<string>) {
    const sql = this.ctx.storage.sql;
    for (const row of sql.exec<{ key: string; value: string }>("SELECT key, value FROM records WHERE key >= 'grant:' AND key < 'grant;'").toArray()) {
      let id: unknown; try { id = (JSON.parse(row.value) as { metadata?: { grant?: unknown } }).metadata?.grant; } catch { /* Not one of ours: it goes. */ }
      if (typeof id === 'string' && known.has(id)) continue;
      const tokens = `token:${row.key.slice('grant:'.length)}:`; sql.exec('DELETE FROM records WHERE key = ? OR substr(key, 1, ?) = ?', row.key, tokens.length, tokens);
    }
  }
}
const seconds = () => Math.floor(Date.now() / 1000);
