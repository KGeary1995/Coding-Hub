import type { CloudTerminal } from '../../../shared/cloud-terminal';
import type { EngineInfo } from '../../../shared/ipc';
import { HubError } from './engine-adapter';

/** Only the provider's hosted terminal flags. Local tools, permissions and prompt injection do not travel. */
export function cloudArguments(cloud: CloudTerminal, info: EngineInfo): string[] {
  // A CLI whose check failed or ran out of time advertises nothing: the reason is said, not "update it" (as buildLaunch does).
  if (!info.available) throw new HubError('ENGINE_UNAVAILABLE', info.error ?? 'CLI is unavailable.');
  // Some Codex installations advertise the task browser instead of interactive sessions.
  if ('job' in cloud) {
    if (info.engine !== 'codex' || !info.supportsCloudTasks) throw new HubError('CLOUD_UNAVAILABLE', 'This CLI does not advertise Codex Cloud tasks.');
    if (cloud.job === 'browse') return ['cloud'];
    if (cloud.job === 'exec') return ['cloud', 'exec', '--env', cloud.environment, cloud.task];
    return ['cloud', cloud.job, cloud.session];
  }
  if (info.engine !== cloud.engine || !info.supportsCloud || ('session' in cloud && cloud.session && cloud.engine !== 'claude' && !info.supportsResume)
    || (cloud.engine === 'gemini' && cloud.newProject && !info.supportsNewCloudProject)
    || ((cloud.engine === 'codex' && cloud.environment || cloud.engine === 'gemini' && cloud.project) && !info.supportsCloudTarget)) {
    throw new HubError('CLOUD_UNAVAILABLE', 'This CLI does not advertise the requested cloud option. Update it and check your account’s cloud access.');
  }
  switch (cloud.engine) {
    case 'claude': return ['--cloud', cloud.action === 'attach' ? cloud.session : cloud.task];
    case 'codex': return cloud.session ? ['resume', '--cloud', cloud.session] : ['--cloud', ...(cloud.environment ? ['--env', cloud.environment] : [])];
    case 'gemini': return ['--remote-agent', ...(cloud.newProject ? ['--new-project'] : []), ...(cloud.project ? ['--project', cloud.project] : []), ...(cloud.session ? ['--conversation', cloud.session] : []),
      ...(cloud.model ? ['--model', cloud.model] : []), ...(cloud.effort ? ['--effort', cloud.effort] : []), ...(cloud.level ? ['--mode', cloud.level === 'plan' ? 'plan' : 'accept-edits'] : []), ...(cloud.prompt ? [`--prompt-interactive=${cloud.prompt}`] : [])];
  }
}
