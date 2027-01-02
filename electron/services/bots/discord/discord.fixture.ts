import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { OP, type GatewayPayload } from './gateway';

/**
 * A stand-in for Discord on 127.0.0.1, for tests and screenshots (never used by the running app): its HTTP API as far as
 * Trace uses it, and a Gateway over a minimal RFC 6455 WebSocket (text, close and ping frames; a client's frames are
 * masked, the server's are not). The Gateway answers Hello, Identify (READY), Resume (RESUMED) and heartbeats by itself;
 * a test scripts the rest: dispatches, Reconnect, Invalid Session, closes, and going silent.
 */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length; const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]) : (() => { const value = Buffer.alloc(10); value[0] = 0x80 | opcode; value[1] = 127; value.writeBigUInt64BE(BigInt(length), 2); return value; })();
  return Buffer.concat([head, payload]);
}
/** One client connection: frames read off the socket, text frames handed on as parsed payloads. */
export class FakeConnection {
  private buffer = Buffer.alloc(0); closed = false; readonly received: GatewayPayload[] = [];
  constructor(private socket: Duplex, private onPayload: (connection: FakeConnection, payload: GatewayPayload) => void, readonly url: string) {
    socket.on('data', (chunk: Buffer) => { this.buffer = Buffer.concat([this.buffer, chunk]); this.read(); });
    socket.on('close', () => { this.closed = true; }); socket.on('error', () => { this.closed = true; });
  }
  private read() {
    for (;;) {
      if (this.buffer.length < 2) return; const opcode = this.buffer[0] & 15; const masked = (this.buffer[1] & 128) !== 0; let length = this.buffer[1] & 127; let offset = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); offset = 4; } else if (length === 127) { if (this.buffer.length < 10) return; length = Number(this.buffer.readBigUInt64BE(2)); offset = 10; }
      const mask = masked ? this.buffer.subarray(offset, offset + 4) : null; if (masked) offset += 4; if (this.buffer.length < offset + length) return;
      const data = Buffer.from(this.buffer.subarray(offset, offset + length)); if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      this.buffer = this.buffer.subarray(offset + length);
      if (opcode === 8) { if (!this.closed) { this.closed = true; try { this.socket.write(frame(8, data.subarray(0, 2))); } catch { /* Gone. */ } this.socket.end(); } return; }
      if (opcode === 9) { this.socket.write(frame(10, data)); continue; }
      if (opcode === 1) { let payload: GatewayPayload; try { payload = JSON.parse(data.toString('utf8')) as GatewayPayload; } catch { continue; } this.received.push(payload); this.onPayload(this, payload); }
    }
  }
  send(payload: GatewayPayload) { if (!this.closed) this.socket.write(frame(1, Buffer.from(JSON.stringify(payload)))); }
  /** Closes with a code, as Discord does (4004, 4014 …). */
  close(code: number) { if (this.closed) return; this.closed = true; const body = Buffer.alloc(2); body.writeUInt16BE(code); this.socket.write(frame(8, body)); this.socket.end(); }
  /** Drops the connection without a close frame. */
  drop() { this.closed = true; this.socket.destroy(); }
}

export interface FakeGuild { id: string; name: string; joined_at: string }
export interface FakeOverwrite { id: string; type: number; allow: string; deny: string }
export interface FakeChannel { id: string; name: string; type: number; parent_id: string | null; guild_id: string; permission_overwrites?: FakeOverwrite[] }
export interface FakeMessage { id: string; channel_id: string; content: string; type?: number; timestamp?: string; flags?: number; allowed_mentions?: unknown; file?: string; components?: unknown[]; author?: { id: string; username: string; bot?: boolean }; attachments?: unknown[] }
let nextId = 1_300_000_000_000_000_000n;
export const snowflake = () => String(nextId++);

/** Discord's HTTP API and Gateway in one server. `token`: the one it accepts; anything else is 401 (or 4004 on the Gateway). */
export class FakeDiscord {
  server = http.createServer((request, response) => void this.handle(request, response));
  connections: FakeConnection[] = []; requests: { method: string; path: string; body: unknown }[] = [];
  token: string; heartbeatInterval = 45_000; ackHeartbeats = true; identifyClose: number | null = null;
  /** Resume answered with Invalid Session (d true), as when Discord cannot resume; no Hello sent on connect. */
  refuseResume = false; silent = false;
  /** Posts taken before the next ones fail (HTTP 400), and the Gateway address /gateway/bot gives instead of its own. */
  postsLeft: number | null = null; gatewayUrl: string | null = null;
  /** Server members by user id, with a nickname (Get Guild Member); one not here is 404 Unknown Member. */
  members = new Map<string, { username: string; global_name?: string | null; nick?: string | null }>();
  app = { id: '1098765432109876543', name: 'Trace', bot_public: false, flags: 1 << 19 };
  user = { id: '1098765432109876543', username: 'Trace', bot: true };
  guilds: FakeGuild[] = []; channels: FakeChannel[] = []; messages: FakeMessage[] = []; left: string[] = [];
  /** People's messages (say), which Get Channel Messages returns with the bot's own; typing indicators and interaction callbacks asked for. */
  said: FakeMessage[] = []; typing: string[] = []; callbacks: { id: string; token: string; body: { type: number; data?: Record<string, unknown> } }[] = [];
  /** Webhooks made (Create Webhook), and what was posted through them; both by their own token, with no bot token. */
  webhooks: { id: string; token: string; channel_id: string; name: string; user?: string }[] = []; hooked: { id: string; body: unknown; authorization?: string }[] = [];
  /** Holds the answer to Create Webhook, made already, until it resolves. */
  holdHook: Promise<void> | null = null;
  /** Creations of a webhook whose answer is lost: made, then the connection dropped. */
  loseHooks = 0;
  sessionStart = { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 };
  /** Routes answered 403 (by "METHOD /path-prefix"). */
  forbid = new Set<string>();
  private seq = 0;
  constructor(token: string) { this.token = token; this.server.on('upgrade', (request, socket) => this.upgrade(request, socket)); }
  async listen(): Promise<{ api: string; gateway: string }> { await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve)); const port = (this.server.address() as AddressInfo).port; return { api: `http://127.0.0.1:${port}/api/v10`, gateway: `ws://127.0.0.1:${port}/gateway` }; }
  async close() { for (const connection of this.connections) connection.drop(); await new Promise<void>((resolve) => this.server.close(() => resolve())); }
  get live() { return this.connections.filter((connection) => !connection.closed); }
  get last() { return this.connections.at(-1)!; }
  get url() { const address = this.server.address() as AddressInfo; return `ws://127.0.0.1:${address.port}`; }
  dispatch(t: string, d: unknown, connection = this.live.at(-1)) { connection?.send({ op: OP.DISPATCH, t, s: ++this.seq, d }); }
  /** A guild the bot joins now: a GUILD_CREATE to the live connection. */
  join(guild: Omit<FakeGuild, 'joined_at'> & { joined_at?: string }) { const full = { joined_at: new Date().toISOString(), ...guild }; this.guilds.push(full); this.dispatch('GUILD_CREATE', { ...full, unavailable: false, channels: this.channels.filter((channel) => channel.guild_id === full.id) }); }
  /** A person's message in a channel of a guild (or a DM: no guild). */
  say(author: { id: string; username: string; global_name?: string; bot?: boolean }, content: string, channelId = '555555555555555555', guildId?: string, extra: Record<string, unknown> = {}) { const id = snowflake(); this.said.push({ id, channel_id: channelId, content, author, type: 0, ...extra }); this.dispatch('MESSAGE_CREATE', { id, channel_id: channelId, guild_id: guildId, author, content, type: 0, ...extra }); return id; }
  /** A message sent while Trace was away: kept for Get Channel Messages, no event. */
  missed(author: { id: string; username: string; bot?: boolean }, content: string, channelId: string, extra: Record<string, unknown> = {}) { const id = snowflake(); this.said.push({ id, channel_id: channelId, content, author, type: 0, ...extra }); return id; }
  /** A button pressed: an INTERACTION_CREATE (a message component) from `user` in a guild. */
  press(user: { id: string; username: string }, customId: string, channelId: string, guildId: string, messageId = '1') { const id = snowflake(); const token = `tok-${id}`; this.dispatch('INTERACTION_CREATE', { id, token, type: 3, application_id: this.app.id, guild_id: guildId, channel_id: channelId, member: { user }, data: { custom_id: customId, component_type: 2 }, message: { id: messageId } }); return { id, token }; }

  private upgrade(request: http.IncomingMessage, socket: Duplex) {
    const key = request.headers['sec-websocket-key']; if (!key) { socket.destroy(); return; }
    socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${createHash('sha1').update(key + GUID).digest('base64')}`, '', ''].join('\r\n'));
    const connection = new FakeConnection(socket, (from, payload) => this.gateway(from, payload), request.url ?? ''); this.connections.push(connection);
    if (!this.silent) connection.send({ op: OP.HELLO, d: { heartbeat_interval: this.heartbeatInterval } });
  }
  private gateway(connection: FakeConnection, payload: GatewayPayload) {
    const d = payload.d as Record<string, unknown> | null;
    if (payload.op === OP.HEARTBEAT) { if (this.ackHeartbeats) connection.send({ op: OP.HEARTBEAT_ACK }); return; }
    if (payload.op === OP.IDENTIFY) {
      if (d?.token !== this.token) { connection.close(4004); return; }
      if (this.identifyClose) { connection.close(this.identifyClose); return; }
      this.sessionStart.remaining--;
      connection.send({ op: OP.DISPATCH, t: 'READY', s: ++this.seq, d: { v: 10, user: this.user, session_id: randomUUID(), resume_gateway_url: this.url + '/resume', application: { id: this.app.id, flags: this.app.flags }, guilds: this.guilds.map((guild) => ({ id: guild.id, unavailable: true })) } });
      for (const guild of this.guilds) connection.send({ op: OP.DISPATCH, t: 'GUILD_CREATE', s: ++this.seq, d: { ...guild, unavailable: false } });
      return;
    }
    if (payload.op === OP.RESUME) { if (d?.token !== this.token) { connection.close(4004); return; } if (this.refuseResume) { connection.send({ op: OP.INVALID_SESSION, d: true }); return; } connection.send({ op: OP.DISPATCH, t: 'RESUMED', s: ++this.seq, d: {} }); }
  }
  private async handle(request: http.IncomingMessage, response: http.ServerResponse) {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer); const raw = Buffer.concat(chunks);
    const type = String(request.headers['content-type'] ?? ''); let body: unknown = null;
    if (type.startsWith('application/json')) { try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; } }
    else if (type.startsWith('multipart/form-data')) { const text = raw.toString('utf8'); const json = /name="payload_json"\r\n\r\n([\s\S]*?)\r\n--/.exec(text)?.[1]; const file = /name="files\[0\]"; filename="[^"]*"\r\nContent-Type: [^\r]*\r\n\r\n([\s\S]*?)\r\n--/.exec(text)?.[1]; body = { ...(json ? JSON.parse(json) as object : {}), file }; }
    const path = (request.url ?? '').replace(/^\/api\/v10/, ''); const method = request.method ?? 'GET'; this.requests.push({ method, path, body });
    const reply = (status: number, value?: unknown) => { response.writeHead(status, { 'content-type': 'application/json', 'x-ratelimit-bucket': 'fake', 'x-ratelimit-remaining': '5', 'x-ratelimit-reset-after': '1' }); response.end(status === 204 ? undefined : JSON.stringify(value ?? {})); };
    const hook = /^\/webhooks\/(\d+)\/([\w-]+)(?:\?.*)?$/.exec(path);
    if (hook) {
      const found = this.webhooks.find((item) => item.id === hook[1] && item.token === hook[2]); if (!found) return reply(404, { message: 'Unknown Webhook', code: 10015 });
      if (method === 'DELETE') { this.webhooks = this.webhooks.filter((item) => item !== found); return reply(204); }
      if (method === 'POST') { this.hooked.push({ id: found.id, body, ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}) }); return reply(200, { id: snowflake() }); }
    }
    if (request.headers.authorization !== `Bot ${this.token}`) return reply(401, { message: '401: Unauthorized', code: 0 });
    if ([...this.forbid].some((rule) => `${method} ${path}`.startsWith(rule))) return reply(403, { message: 'Missing Permissions', code: 50013 });
    let match: RegExpExecArray | null;
    if (method === 'GET' && path === '/users/@me') return reply(200, this.user);
    if (method === 'GET' && path === '/applications/@me') return reply(200, this.app);
    if (method === 'GET' && path === '/gateway/bot') return reply(200, { url: this.gatewayUrl ?? this.url, shards: 1, session_start_limit: this.sessionStart });
    if ((match = /^\/users\/@me\/guilds\/(\d+)$/.exec(path)) && method === 'DELETE') { this.left.push(match[1]); this.guilds = this.guilds.filter((guild) => guild.id !== match![1]); return reply(204); }
    if ((match = /^\/guilds\/(\d+)$/.exec(path)) && method === 'GET') { const guild = this.guilds.find((item) => item.id === match![1]); return guild ? reply(200, guild) : reply(404, { message: 'Unknown Guild', code: 10004 }); }
    if ((match = /^\/guilds\/(\d+)\/channels$/.exec(path))) {
      const guildId = match[1]; if (method === 'GET') return reply(200, this.channels.filter((channel) => channel.guild_id === guildId));
      const input = body as { name: string; type: number; parent_id?: string; topic?: string; permission_overwrites?: FakeOverwrite[] }; const channel = { id: snowflake(), name: input.type === 0 ? input.name.toLowerCase().replace(/\s+/g, '-') : input.name, type: input.type, parent_id: input.parent_id ?? null, guild_id: guildId, permission_overwrites: input.permission_overwrites ?? [] };
      this.channels.push(channel); return reply(201, channel);
    }
    if ((match = /^\/channels\/(\d+)$/.exec(path)) && method === 'PATCH') { const channel = this.channels.find((item) => item.id === match![1]); if (!channel) return reply(404, { message: 'Unknown Channel', code: 10003 }); channel.name = (body as { name: string }).name; return reply(200, channel); }
    if ((match = /^\/channels\/(\d+)\/messages$/.exec(path)) && method === 'POST') {
      if (!this.channels.some((item) => item.id === match![1]) && match[1] !== '555555555555555555') return reply(404, { message: 'Unknown Channel', code: 10003 });
      if (this.postsLeft !== null) { if (this.postsLeft <= 0) return reply(400, { message: 'Cannot send an empty message', code: 50006 }); this.postsLeft--; }
      const input = body as { content: string; flags?: number; allowed_mentions?: unknown; file?: string }; const message = { id: snowflake(), channel_id: match[1], ...input }; this.messages.push(message); return reply(200, message);
    }
    if ((match = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(path)) && method === 'DELETE') { this.messages = this.messages.filter((item) => item.id !== match![2]); return reply(204); }
    if ((match = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(path)) && method === 'PATCH') { const message = this.messages.find((item) => item.id === match![2]); if (!message) return reply(404, { message: 'Unknown Message', code: 10008 }); Object.assign(message, body as object); return reply(200, message); }
    if ((match = /^\/channels\/(\d+)\/messages(?:\?(.*))?$/.exec(path)) && method === 'GET') {
      const query = new URLSearchParams(match[2] ?? ''); const after = query.get('after'); const limit = Number(query.get('limit') ?? 50);
      const all = [...this.messages.map((item) => ({ author: { id: this.user.id, username: this.user.username, bot: true }, type: 0, ...item })), ...this.said].filter((item) => item.channel_id === match![1] && (!after || BigInt(item.id) > BigInt(after)));
      // Newest first, as Discord answers; with `after`, the oldest `limit` after it.
      const sorted = all.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)); const page = after ? sorted.slice(0, limit) : sorted.slice(-limit); return reply(200, page.reverse());
    }
    if ((match = /^\/channels\/(\d+)\/webhooks$/.exec(path)) && method === 'POST') { const made = { id: snowflake(), token: `hook-${'t'.repeat(40)}${this.webhooks.length}`, channel_id: match[1], name: (body as { name: string }).name }; this.webhooks.push(made); if (this.loseHooks > 0) { this.loseHooks--; response.destroy(); return; } await this.holdHook; return reply(200, { type: 1, ...made }); }
    if ((match = /^\/channels\/(\d+)\/webhooks$/.exec(path)) && method === 'GET') return reply(200, this.webhooks.filter((item) => item.channel_id === match![1]).map(({ user, ...item }) => ({ type: 1, ...item, user: { id: user ?? this.user.id } })));
    if ((match = /^\/webhooks\/(\d+)$/.exec(path)) && method === 'DELETE') { this.webhooks = this.webhooks.filter((item) => item.id !== match![1]); return reply(204); }
    if ((match = /^\/channels\/(\d+)\/typing$/.exec(path)) && method === 'POST') { this.typing.push(match[1]); return reply(204); }
    if ((match = /^\/interactions\/(\d+)\/([^/]+)\/callback$/.exec(path)) && method === 'POST') { this.callbacks.push({ id: match[1], token: match[2], body: body as { type: number } }); return reply(204); }
    if ((match = /^\/channels\/(\d+)\/permissions\/(\d+)$/.exec(path))) {
      const channel = this.channels.find((item) => item.id === match![1]); if (!channel) return reply(404, { message: 'Unknown Channel', code: 10003 });
      const others = (channel.permission_overwrites ?? []).filter((item) => item.id !== match![2]);
      if (method === 'PUT') { const input = body as { type: number; allow?: string; deny?: string }; channel.permission_overwrites = [...others, { id: match[2], type: input.type, allow: input.allow ?? '0', deny: input.deny ?? '0' }]; return reply(204); }
      if (method === 'DELETE') { channel.permission_overwrites = others; return reply(204); }
    }
    if ((match = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(path)) && method === 'GET') { const member = this.members.get(match[2]); return member ? reply(200, { nick: member.nick ?? null, user: { id: match[2], username: member.username, global_name: member.global_name ?? null } }) : reply(404, { message: 'Unknown Member', code: 10007 }); }
    return reply(404, { message: '404: Not Found', code: 0 });
  }
}
