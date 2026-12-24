import { AuthorizationError, CimdFetchError, OAuthError, OAuthProvider, type AuthRequest, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { CONNECTOR_GRANT_MS, CONNECTOR_SOCKET_PATH, type ConnectorClient } from '../../shared/connector';
import { mcp } from './mcp';
import { codePage, problemPage } from './page';
import type { Env, RelayCalls } from './relay';
import { storeIn } from './store';
export { Relay } from './relay';

/** What a sign-in carries: Trace's id for it, and when it was given. */
interface Props { grant: string; since: number }
type SignInEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };
const DAY = 24 * 60 * 60; const IDLE = 30 * DAY; const MAX_BODY = 64 * 1024; const USER = 'owner';
/**
 * The only two assistants: a client is known by the address of the document its maker publishes about it (a Client ID
 * Metadata Document), so nobody can register one of their own, and each returns only to its maker's own address.
 */
const ASSISTANTS = [
  { client: /^https:\/\/claude\.ai\/oauth\/[\w-]+(\/[\w-]+)*$/, returns: /^https:\/\/claude\.ai\/api\/mcp\/auth_callback$/ },
  { client: /^https:\/\/chatgpt\.com\/oauth\/([\w-]+\/)?client\.json$/, returns: /^https:\/\/chatgpt\.com\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]{1,128})$/ },
];
const known = (clientId: string) => ASSISTANTS.find((item) => item.client.test(clientId));

/** One sign-in server for each address the relay answers on: a token is good for that address alone. */
const providers = new Map<string, OAuthProvider<Env>>();
function providerFor(origin: string) {
  const made = providers.get(origin); if (made) return made;
  const provider = new OAuthProvider<Env>({
    apiRoute: '/mcp', apiHandler: { fetch: (request, env, ctx) => mcp(request as Request, (tool, args) => theRelay(env).call((ctx.props as Props).grant, tool, args)) },
    defaultHandler: { fetch: (request, env) => new URL(request.url).pathname === '/authorize' ? authorize(request as Request, env as SignInEnv) : new Response('Not found\n', { status: 404 }) },
    authorizeEndpoint: '/authorize', tokenEndpoint: '/oauth/token',
    scopesSupported: ['trace.read', 'offline_access'], requiredScopes: ['trace.read'],
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: 'Trace' },
    clientIdMetadataDocumentEnabled: true, clientIdMetadataDocumentFallback: { eligible: (clientId) => Boolean(known(clientId)) },
    accessTokenTTL: 60 * 60, refreshTokenTTL: IDLE, refreshTokenIdleTTL: IDLE,
    // 90 days in any case: each use may extend it by 30 days, never past that.
    tokenExchangeCallback: ({ grantType, props }) => {
      if (grantType !== 'refresh_token') return;
      const left = Math.floor(((props as Props).since + CONNECTOR_GRANT_MS - Date.now()) / 1000);
      if (left < 60) throw new OAuthError('invalid_grant', { description: 'This sign-in has ended. Connect again.' });
      return { refreshTokenIdleTTL: Math.min(IDLE, left) };
    },
    onError: () => { /* Nothing is logged. */ },
  });
  if (providers.size > 8) providers.clear(); providers.set(origin, provider); return provider;
}
const theRelay = (env: Env) => env.RELAY.getByName('relay') as unknown as RelayCalls;

const CLOSED = () => problemPage('Open Trace first', 'In Trace, open Settings → Phone and computers → Assistants and choose Connect an assistant. Then connect again from Claude or ChatGPT.', 403);
/** The sign-in page. Nothing here is answered unless the person has opened sign-in in Trace. */
async function authorize(request: Request, env: SignInEnv): Promise<Response> {
  const relay = theRelay(env); const oauth = env.OAUTH_PROVIDER; if (!await relay.windowOpen()) return CLOSED();
  try {
    if (request.method === 'GET') {
      const asked = new URL(request.url).searchParams; const assistant = known(asked.get('client_id') ?? '');
      // Checked before the library reads the client's document, and never answered with a redirect.
      if (!assistant) return problemPage('Not an assistant Trace knows', 'Only Claude and ChatGPT can connect.');
      // Codex and Claude Code sign in from the computer itself, and return to an address on it: any program there could do the same.
      if (!assistant.returns.test(asked.get('redirect_uri') ?? '')) return problemPage('Add it on the website', 'This request came from an app on a computer, such as Codex or Claude Code. Add the connector to your account on claude.ai or chatgpt.com instead.');
      const parsed = await oauth.parseAuthRequest(request); if (parsed.codeChallengeMethod !== 'S256' || !parsed.codeChallenge) return problemPage('This sign-in is not safe', 'The assistant did not protect its sign-in (PKCE).');
      return await ask(oauth, parsed);
    }
    if (request.method !== 'POST') return new Response('Not allowed\n', { status: 405 });
    const form = new URLSearchParams(await request.text()); const handle = form.get('handle') ?? '';
    if (form.get('decision') !== 'connect') { const denied = await oauth.denyConsent(request, handle); return new Response(null, { status: 302, headers: denied.headers }); }
    const approved = await oauth.approveConsent(request, handle, { scope: ['trace.read'] }); const client = await named(oauth, approved.request);
    const answer = await relay.code((form.get('code') ?? '').replace(/\D/g, '').slice(0, 16), client);
    if (!answer.ok) return answer.code === 'WRONG' ? await ask(oauth, approved.request, answer.message) : answer.code === 'CLOSED' ? CLOSED() : problemPage('Not connected', answer.message, 503);
    const { grant } = answer.value as { grant: string }; const props: Props = { grant, since: Date.now() };
    const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: USER, metadata: { grant }, scope: ['trace.read'], props });
    approved.headers.set('location', redirectTo); return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError) return problemPage('Not connected', `${error.description}. Start again from the assistant.`);
    if (error instanceof CimdFetchError) return problemPage('Not connected', 'The assistant could not be verified. Try again in a few minutes.', 502);
    throw error;
  }
}
async function named(oauth: OAuthHelpers, request: AuthRequest): Promise<ConnectorClient> { const { clientName } = await oauth.describeConsent(request); return { name: clientName.slice(0, 60), domain: new URL(request.clientId).host }; }
async function ask(oauth: OAuthHelpers, request: AuthRequest, problem?: string) { const client = await named(oauth, request); const { handle, headers } = await oauth.beginConsent(request); return codePage(client, handle, headers, problem); }

/** The client a token request is for: its `client_id`, or the issuer of the assertion it signs in with. */
function tokenClient(body: string) {
  const form = new URLSearchParams(body); const id = form.get('client_id'); if (id) return id;
  try { return String((JSON.parse(atob((form.get('client_assertion') ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { iss?: unknown }).iss); } catch { return ''; }
}
/** A request's body, or null when it is larger than anything an assistant sends. */
async function bodyOf(request: Request) {
  if (!request.body) return '';
  const reader = request.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_BODY) { await reader.cancel(); return null; } parts.push(value); }
  return new TextDecoder().decode(await new Blob(parts).arrayBuffer());
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url); const from = request.headers.get('cf-connecting-ip') ?? 'none'; const assistant = url.pathname === '/mcp' || url.pathname.startsWith('/mcp/');
    if (!(await (assistant ? env.CALL_LIMIT : env.SIGN_IN_LIMIT).limit({ key: from })).success) return new Response('Too many requests\n', { status: 429, headers: { 'retry-after': '60' } });
    // Assistants call from their servers and Trace is not a web page: neither sends an Origin.
    if ((assistant || url.pathname === CONNECTOR_SOCKET_PATH) && request.headers.has('origin')) return new Response('Forbidden\n', { status: 403 });
    if (url.pathname === CONNECTOR_SOCKET_PATH) return request.headers.get('upgrade')?.toLowerCase() === 'websocket' ? theRelay(env).fetch(request as unknown as Request) : new Response('Not found\n', { status: 404 });
    let checked: Request = request as unknown as Request;
    if (request.method === 'POST') {
      const body = await bodyOf(checked); if (body === null) return new Response('Too large\n', { status: 413 });
      if (url.pathname === '/oauth/token' && !known(tokenClient(body))) return Response.json({ error: 'invalid_client' }, { status: 401, headers: { 'cache-control': 'no-store' } });
      checked = new Request(request.url, { method: 'POST', headers: request.headers, body });
    }
    return providerFor(url.origin).fetch(checked, { ...env, OAUTH_KV: storeIn(theRelay(env)) }, ctx);
  },
} satisfies ExportedHandler<Env>;
