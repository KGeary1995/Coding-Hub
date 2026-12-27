import { DISCORD_API } from '../../../../shared/bot-discord';

/**
 * Discord's HTTP API for bots (docs/bots.md, section 18), as its rate-limit page asks: each route's bucket read from
 * `X-RateLimit-Bucket` / `-Remaining` / `-Reset-After` and waited out before the next request to it, at most 50 requests a
 * second in all, a 429 waited out (`retry_after`) and tried again. A 401 stops every request until the token is replaced,
 * and a 403 stops that route until Try again: each would count toward the invalid-request limit (10,000 401, 403 and 429
 * answers in 10 minutes ban this computer's address for a while). The token goes into the Authorization header in one
 * place (`headers`) and nowhere else: never in an error, a log or a message.
 */
export class DiscordError extends Error {
  constructor(readonly status: number, readonly code: number | null, message: string) { super(message); }
}
export interface RestOptions { base?: string; fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; version?: string; timeoutMs?: number }
type Bucket = { remaining: number; resetAt: number };
export const GLOBAL_PER_SECOND = 50; export const REST_TRIES = 3;
/**
 * The route a rate limit belongs to: the path with ids replaced, except a channel's, guild's or webhook's (Discord's "major
 * parameters", whose limits are kept apart per id).
 */
export function routeKey(method: string, path: string): string {
  // An interaction's callback names its token: one route for all of them, so no token is kept as a route's name.
  if (/^\/interactions\/\d{15,21}\/[^/]+\/callback$/.test(path.split('?')[0])) return `${method} /interactions/:id/:token/callback`;
  const parts = path.split('?')[0].split('/'); return `${method} ${parts.map((part, index) => /^\d{15,21}$/.test(part) && !['channels', 'guilds', 'webhooks'].includes(parts[index - 1]) ? ':id' : part).join('/')}`;
}
/** The id a route's limit is kept apart by (its channel, guild or webhook), or ''. */
const majorOf = (path: string) => /\/(?:channels|guilds|webhooks)\/(\d{15,21})/.exec(path)?.[1] ?? '';

export class DiscordRest {
  /** Why every request is refused now (the token was refused), or null. */
  halted: string | null = null;
  /** Routes that answered 403: not asked again until `reset`. */
  private forbidden = new Set<string>();
  private routes = new Map<string, string>(); private buckets = new Map<string, Bucket>(); private globalUntil = 0; private sent: number[] = [];
  /** One request at a time per route, in the order asked, so a bucket's count is never raced. */
  private lanes = new Map<string, Promise<unknown>>();
  private base: string; private fetchFn: typeof fetch; private now: () => number; private sleep: (ms: number) => Promise<void>;
  constructor(private token: () => string | null, private options: RestOptions = {}) {
    this.base = options.base ?? DISCORD_API; this.fetchFn = options.fetch ?? ((...args) => fetch(...args)); this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }
  /** Whether a route is not asked (it answered 403) until `reset`. */
  get refusing() { return this.forbidden.size > 0; }
  /** Try again: after a new token, or the person's Try again. */
  reset() { this.halted = null; this.forbidden.clear(); }
  /** The only place the token is read for a request. Discord asks for `DiscordBot (url, version)` as the User-Agent. */
  private headers(json: boolean): Record<string, string> {
    const token = this.token(); if (!token) throw new DiscordError(0, null, 'Trace has no Discord bot token.');
    return { authorization: `Bot ${token}`, 'user-agent': `DiscordBot (https://github.com/KGeary1995/trace-releases, ${this.options.version ?? '1'})`, ...(json ? { 'content-type': 'application/json' } : {}) };
  }
  /** `once`: not asked again when no clear answer came (no connection, a 5xx), for what must not be made twice; a 429 is still waited out. */
  request<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', path: string, body?: unknown, once = false): Promise<T> {
    const key = routeKey(method, path); const lane = this.lanes.get(key) ?? Promise.resolve();
    const next = lane.then(() => this.send<T>(method, path, key, body, once), () => this.send<T>(method, path, key, body, once));
    this.lanes.set(key, next.catch(() => {})); return next;
  }
  /** Waits out the global 50 a second (a sliding second) and a global 429's pause. */
  private async globalTurn() {
    for (;;) {
      const now = this.now(); if (this.globalUntil > now) { await this.sleep(this.globalUntil - now); continue; }
      this.sent = this.sent.filter((at) => now - at < 1000); if (this.sent.length < GLOBAL_PER_SECOND) { this.sent.push(now); return; }
      await this.sleep(1000 - (now - this.sent[0]) + 1);
    }
  }
  private async send<T>(method: string, path: string, key: string, body: unknown, once: boolean): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      if (this.halted) throw new DiscordError(401, null, this.halted);
      if (this.forbidden.has(key)) throw new DiscordError(403, null, 'Discord refused this before (missing permission); Trace does not ask again until you choose Try again.');
      const hash = this.routes.get(key); const bucket = hash ? this.buckets.get(`${hash}:${majorOf(path)}`) : undefined;
      if (bucket && bucket.remaining <= 0 && bucket.resetAt > this.now()) await this.sleep(bucket.resetAt - this.now());
      await this.globalTurn();
      const form = body instanceof FormData;
      let response: Response;
      try { response = await this.fetchFn(`${this.base}${path}`, { method, headers: this.headers(!form && body !== undefined), body: form ? body : body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000) }); }
      catch (error) { if (error instanceof DiscordError) throw error; if (once || attempt >= REST_TRIES) throw new DiscordError(0, null, 'Trace could not reach Discord.'); await this.sleep(1000 * attempt); continue; }
      const read = (name: string) => response.headers.get(name);
      const bucketHash = read('x-ratelimit-bucket'); const remaining = read('x-ratelimit-remaining'); const after = read('x-ratelimit-reset-after');
      if (bucketHash) { this.routes.set(key, bucketHash); if (remaining !== null && after !== null) this.buckets.set(`${bucketHash}:${majorOf(path)}`, { remaining: Number(remaining), resetAt: this.now() + Number(after) * 1000 }); }
      if (response.status === 204) return undefined as T;
      const data = await response.json().catch(() => null) as { message?: string; code?: number; retry_after?: number; global?: boolean } | null;
      if (response.ok) return data as T;
      const code = typeof data?.code === 'number' ? data.code : null;
      if (response.status === 429) {
        const wait = Math.max(0, Number(data?.retry_after ?? read('retry-after') ?? 1)) * 1000;
        if (data?.global || read('x-ratelimit-global')) this.globalUntil = this.now() + wait;
        if (attempt >= REST_TRIES) throw new DiscordError(429, code, 'Discord asked Trace to slow down. It tries again later.');
        await this.sleep(wait); continue;
      }
      if (response.status === 401) { this.halted = 'Discord did not accept the bot token. Replace it in Settings → Discord (Reset Token in the Developer Portal, then Copy).'; throw new DiscordError(401, code, this.halted); }
      // A 403 stops that route, except an interaction's callback: one route for all of them, so one refused press must not stop the next.
      if (response.status === 403) { if (!key.startsWith('POST /interactions/')) this.forbidden.add(key); throw new DiscordError(403, code, `Discord refused it: ${data?.message ?? 'missing permission'}.`); }
      if (response.status >= 500 && !once && attempt < REST_TRIES) { await this.sleep(1000 * attempt); continue; }
      throw new DiscordError(response.status, code, `Discord answered HTTP ${response.status}${data?.message ? `: ${data.message}` : ''}.`);
    }
  }
}
