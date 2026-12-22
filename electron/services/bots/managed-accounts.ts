import { createHash } from 'node:crypto';
import type { ManagedProvider } from '../../../shared/team-ops';
import { HubError } from '../cli/engine-adapter';

/** Consume these before starting renderers, agent CLIs or Git. Never pass a provider key to a guest. */
function take(name: string) {
  const value = process.env[name]?.trim();
  delete process.env[name];
  return value;
}
const e2b = take('CODING_HUB_E2B_API_KEY');
const token = take('CODING_HUB_VERCEL_TOKEN');
const projectId = take('CODING_HUB_VERCEL_PROJECT_ID');
const teamId = take('CODING_HUB_VERCEL_TEAM_ID');

export function managedAccount(provider: ManagedProvider) {
  const fingerprint = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);
  if (provider === 'e2b' && e2b) return { provider, endpoint: 'E2B · key ' + fingerprint(e2b), apiKey: e2b };
  if (provider === 'vercel' && token && projectId && teamId && [projectId, teamId].every(id => /^[a-zA-Z0-9_-]{1,128}$/.test(id)))
    return { provider, endpoint: 'Vercel Sandbox · ' + teamId + ' · ' + projectId + ' · key ' + fingerprint(token), token, projectId, teamId };
  throw new HubError('SANDBOX_ACCOUNT', provider === 'e2b' ? 'Set CODING_HUB_E2B_API_KEY before starting Trace.' :
    'Set CODING_HUB_VERCEL_TOKEN, CODING_HUB_VERCEL_TEAM_ID and CODING_HUB_VERCEL_PROJECT_ID before starting Trace.');
}
