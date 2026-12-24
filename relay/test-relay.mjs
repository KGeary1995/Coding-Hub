// The relay as it is deployed, built and run on this computer in Cloudflare's own runtime (Miniflare), for the tests.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare, Response as FlareResponse } from 'miniflare';
import { unstable_getMiniflareWorkerOptions } from 'wrangler';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CLAUDE = { client: 'https://claude.ai/oauth/mcp-oauth-client-metadata', back: 'https://claude.ai/api/mcp/auth_callback' };
export const CHATGPT = { client: 'https://chatgpt.com/oauth/client.json', back: 'https://chatgpt.com/connector_platform_oauth_redirect' };
/** Stand-ins for what the two makers publish. Claude's name carries markup, to show that it is escaped. */
export const DOCUMENTS = {
  [CLAUDE.client]: { client_id: CLAUDE.client, client_name: 'Claude <b>', redirect_uris: [CLAUDE.back], token_endpoint_auth_method: 'none' },
  [CHATGPT.client]: { client_id: CHATGPT.client, client_name: 'ChatGPT', redirect_uris: [CHATGPT.back], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], jwks_uri: 'https://chatgpt.com/oauth/jwks.json' },
};
/** `document`: what the relay gets for an address it reads; nothing reaches the internet. */
export function startRelay(out, publicKey, document) {
  execFileSync(process.execPath, [path.join(here, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', out], { cwd: here, stdio: 'ignore' });
  // The settings that are deployed (wrangler.jsonc), with this run's key.
  const { compatibilityDate, compatibilityFlags, durableObjects, ratelimits } = unstable_getMiniflareWorkerOptions(path.join(here, 'wrangler.jsonc')).workerOptions;
  return new Miniflare(convertV4MiniflareOptions({ compatibilityDate, compatibilityFlags, durableObjects, ratelimits, name: 'relay', modules: true, scriptPath: path.join(out, 'index.js'), modulesRoot: out, bindings: { TRACE_PUBLIC_KEY: publicKey }, stripCfConnectingIp: false, host: '127.0.0.1', port: 0,
    outboundService: (request) => { const found = document(request.url); return found ? FlareResponse.json(found) : new FlareResponse('no', { status: 404 }); } }));
}
