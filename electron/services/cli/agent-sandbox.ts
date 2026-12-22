import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import type { CLIEngine } from '../../../shared/types';
import type { BotLevel } from '../../../shared/bots';
import { clearProxies, docker, dockerCli, dockerEndpoint, dockerEnvironment, packTree } from '../bots/objective-checks';
import { projectBase } from '../bots/objective-project';
import { readOnlyGitOptions } from '../repository/git-safety';
import { execFileTree } from '../repository/process-tree';
import { HubError } from './engine-adapter';

export type SandboxAction = 'terminal' | 'login' | 'offline';
export interface SandboxProcess { file: string; args: string[]; env: Record<string, string>; cwd: string; dispose(): Promise<void> }
export interface SandboxRequest {
  engine: CLIEngine; cwd: string; action: SandboxAction;
  routine?: { name: string; level: BotLevel; minutes: number; model: string };
}
export type ConfirmSandbox = (detail: string) => Promise<boolean>;
const image = 'trace-agent:1';
const active = new Set<string>();
export const sandboxBusy = () => active.size > 0;
const fail = (message: string): never => { throw new HubError('AGENT_SANDBOX', message); };

/** Docker receives the provider program and fixed options. A task's text travels over stdin. */
export function agentCommand({ engine, action, routine }: SandboxRequest) {
  const program = engine === 'gemini' ? 'agy' : engine;
  if (routine) {
    if (engine === 'gemini' || action === 'login' || routine.level === 'full') return fail('Choose a Claude or Codex routine at Ask or Allow edits.');
    const edits = routine.level === 'edits';
    return engine === 'claude' ? [program, '-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config',
      '--disable-slash-commands', '--settings', '{"disableAllHooks":true}', '--permission-mode', edits ? 'acceptEdits' : 'dontAsk',
      ...(routine.model ? ['--model', routine.model] : [])] :
      [program, 'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', edits ? 'workspace-write' : 'read-only',
        '--ignore-user-config', '--ignore-rules', '--disable', 'hooks', ...(routine.model ? ['--model', routine.model] : []), '-'];
  }
  if (action === 'login') return engine === 'codex' ? [program, 'login', '--device-auth'] : engine === 'claude' ? [program, 'auth', 'login'] : [program, 'login'];
  return [program];
}

/** A local, time-limited container. Its per-project provider home survives, its working tree does not. */
export async function agentSandbox(request: SandboxRequest, confirm: ConfirmSandbox): Promise<SandboxProcess> {
  const { cwd, engine, action, routine } = request;
  const command = agentCommand(request);
  const endpoint = await dockerEndpoint(false);
  const host = ['--host', endpoint];
  const cli = (...args: string[]) => dockerCli([...host, ...args]);
  const identity = createHash('sha256').update(cwd).digest('hex').slice(0, 24);
  const volume = 'trace-home-' + engine + '-' + identity;
  const name = 'trace-agent-' + randomUUID();
  const id = (await cli('image', 'inspect', '--format', '{{.Id}}', image).catch(() => fail('Start Docker Desktop and build trace-agent:1 using scripts/agent-sandbox.Dockerfile.'))).stdout.toString().trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(id)) return fail('Check the local agent image.');
  const minutes = routine?.minutes ?? 240;
  const login = action === 'login';
  const detail = [engine + ' · ' + cwd, image + ' · ' + id.slice(7, 19) + ' · ' + endpoint,
    routine ? 'Routine: ' + routine.name + ' · ' + (routine.level === 'ask' ? 'Ask' : 'Allow edits') + '. Sends the bot and routine instructions.' : '',
    login ? 'Sign in inside Docker. No project files are copied.' : 'Copies the last Git commit, including any committed secrets. Uncommitted work stays here. The copy and its edits are discarded on exit.',
    action === 'offline' ? 'Network off. Online model requests will be unavailable.' : 'Network on. The agent and project code can send data outside Docker.',
    'Sign-in and settings stay in the Docker volume ' + volume + '. Code in this sandbox can access them. Use a trusted project and image.',
    'No host folders or host login are shared. Stops after ' + minutes + ' minutes.'].filter(Boolean).join('\n\n');
  if (!await confirm(detail)) throw new HubError('START_CANCELLED', 'Docker launch cancelled.');
  active.add(name);
  let created = false; let disposing: Promise<void> | undefined;
  const dispose = () => disposing ??= (async () => {
    try { if (created) await cli('rm', '-f', name).catch(() => {}); } finally { active.delete(name); }
  })();
  try {
    if (await dockerEndpoint(false) !== endpoint) fail('The Docker endpoint changed. Review the launch again.');
    let pack: Awaited<ReturnType<typeof packTree>> | undefined;
    if (!login) {
      const { base } = await projectBase(cwd, false);
      const tree = await execFileTree('git', [...await readOnlyGitOptions(cwd), '--no-replace-objects', 'rev-parse', '--verify', base + '^{tree}'],
        { cwd, timeout: 15000, windowsHide: true });
      pack = await packTree(cwd, tree.stdout.toString().trim());
    }
    await cli('volume', 'create', '--label', 'trace.agent-home=' + identity, volume);
    const meta = JSON.parse((await cli('volume', 'inspect', '--format', '{{json .}}', volume)).stdout.toString());
    if (meta.Driver !== 'local' || Object.keys(meta.Options ?? {}).length || meta.Labels?.['trace.agent-home'] !== identity)
      fail('The Docker home volume is not a standard Trace volume. Inspect it in Docker Desktop.');
    created = true;
    await cli('run', '--detach', '--rm', '--init', '--pull=never', '--name', name, '--read-only', '--user', '1000:1000',
      '--network', action === 'offline' ? 'none' : 'bridge', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256',
      '--cpus=2', '--memory=4g', '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=3g,mode=1777', '--mount', 'type=volume,src=' + volume + ',dst=/home/node',
      '--env', 'HOME=/home/node', '--env', 'TERM=xterm-256color', '--log-driver=none', ...clearProxies, '--entrypoint', '/bin/sleep', id, String(minutes * 60 + 30));
    if (pack) {
      await execFileTree(docker, [...host, 'exec', '-i', '--env', 'HOME=/tmp', name, '/bin/sh', '-c', pack.unpack +
        '\ngit -c user.name=Trace -c user.email=trace@example.invalid commit -q --allow-empty -m Snapshot'],
        { input: pack.input, env: dockerEnvironment(), windowsHide: true, timeout: 60000 });
    }
    return { file: docker, args: [...host, 'exec', routine ? '-i' : '-it', '--workdir', login ? '/home/node' : '/tmp/project', name, ...command],
      env: dockerEnvironment(), cwd: os.tmpdir(), dispose };
  } catch (error) {
    await dispose();
    if (error instanceof HubError) throw error;
    return fail('Docker could not prepare the sandbox. Check the local image, Git project and Docker Desktop.');
  }
}
