import type { CloudTerminal } from '../../../shared/cloud-terminal';
import type { EngineInfo } from '../../../shared/ipc';
import { HubError } from './engine-adapter';

/** Only the provider's hosted terminal flags. Local tools, permissions and prompt injection do not travel. */
export function cloudArguments(cloud: CloudTerminal, info: EngineInfo): string[] {
  if (info.engine !== cloud.engine || !info.supportsCloud || ('session' in cloud && cloud.session && cloud.engine !== 'claude' && !info.supportsResume)
    || (cloud.engine === 'gemini' && cloud.newProject && !info.supportsNewCloudProject)
    || ((cloud.engine === 'codex' && cloud.environment || cloud.engine === 'gemini' && cloud.project) && !info.supportsCloudTarget)) {
    throw new HubError('CLOUD_UNAVAILABLE', 'This CLI does not advertise the requested cloud option. Update it and check your account’s cloud access.');
  }
  switch (cloud.engine) {
    case 'claude': return ['--cloud', cloud.action === 'attach' ? cloud.session : cloud.task];
    case 'codex': return cloud.session ? ['resume', '--cloud', cloud.session] : ['--cloud', ...(cloud.environment ? ['--env', cloud.environment] : [])];
    case 'gemini': return cloud.newProject ? ['--remote-agent', '--new-project'] : ['--remote-agent', ...(cloud.project ? ['--project', cloud.project] : []), ...(cloud.session ? ['--conversation', cloud.session] : [])];
  }
}
