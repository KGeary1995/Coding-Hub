import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { ObjectiveCheck } from '../../../shared/team-ops';
import { HubError } from '../cli/engine-adapter';
import { hostEnvironment } from '../cli/discovery';
import { readOnlyGitOptions } from '../repository/git-safety';
import { execFileTree, type TreeError } from '../repository/process-tree';
import { failureText } from '../workbench/failure-text';
import { redactSecrets } from './threats';

const image = 'node:22-bookworm';
function fail(message: string): never { throw new HubError('OBJECTIVE_CHECK', message); }
export const docker = process.platform === 'win32' ? 'docker.exe' : 'docker';
export function environment() {
  const env = hostEnvironment();
  for (const key of Object.keys(env)) if (/^DOCKER_(?:HOST|CONTEXT|TLS|TLS_VERIFY|CERT_PATH)$/i.test(key)) delete env[key];
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[key] = [env[key], path.join(os.homedir(), '.docker', 'bin')].join(path.delimiter);
  return env;
}
const cli = (args: string[]) => execFileTree(docker, args, { env: environment(), timeout: 15000, windowsHide: true, maxBuffer: 65536 });

/** Resolve the owner's Docker CLI context before confirmation. Pin its address, never a renderer-supplied host. */
export async function dockerEndpoint(remote: boolean) {
  const result = await cli(['context', 'inspect', ...(remote ? ['trace-cloud'] : []), '--format', '{{.Endpoints.docker.Host}}'])
    .catch(() => fail(remote ? 'Configure a Docker SSH context named trace-cloud first.' : 'Install Docker Desktop and select a local context.'));
  const host = result.stdout.toString().trim();
  if (remote ? !/^ssh:\/\/(?:[\w.-]+@)?[\w.-]+(?::\d{1,5})?$/.test(host) : !/^(unix:\/\/\/[^\r\n]+|npipe:\/\/\/\/\.\/pipe\/[\w.-]+)$/.test(host))
    fail(remote ? 'Use an SSH endpoint for trace-cloud.' : 'Select a local Docker socket. Remote checks require separate approval.');
  return host;
}
export async function requireImage(endpoint: string) {
  await localImage(endpoint);
}

export async function localImage(endpoint: string) {
  const result = await cli(['--host', endpoint, 'image', 'inspect', '--format', '{{.Id}}', image])
    .catch(() => fail('Start Docker and run docker pull node:22-bookworm on the selected engine before checking.'));
  const id = result.stdout.toString().trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(id)) fail('Docker did not report a valid image ID.');
  return id;
}

/** Only a tree and its blobs cross the boundary. No host mounts, Git history, user config, model access or host shell. */
export async function dockerCheck(dir: string, tree: string, endpoint: string, remote: boolean, network: boolean, signal: AbortSignal): Promise<ObjectiveCheck> {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree) || !endpoint || await dockerEndpoint(remote) !== endpoint)
    fail('The Docker context or reviewed revision changed. Start a new objective.');
  const at = Date.now();
  const name = 'trace-check-' + randomUUID();
  const pack = await execFileTree('git', [...await readOnlyGitOptions(dir), 'pack-objects', '--stdout', '--revs', '--no-reuse-delta'], {
    cwd: dir, env: { ...hostEnvironment(), GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' }, input: Buffer.from(tree + '\n'),
    windowsHide: true, signal, timeout: 60000, maxBuffer: 64 * 1024 * 1024,
  }).catch(() => fail('Cannot package the reviewed tree. Check Git and the 64 MB compressed limit.'));
  signal.throwIfAborted();
  const commands = [
    'mkdir /tmp/project && cd /tmp/project || exit 10',
    'git init -q --object-format=' + (tree.length === 64 ? 'sha256' : 'sha1') + ' && git unpack-objects -q && git read-tree ' + tree + ' && git checkout-index -a || exit 10',
    'test -f package.json && test ! -L package.json && node -e \'const t=require("./package.json").scripts?.test; if(typeof t!=="string"||!t.trim()||/no test specified/i.test(t))process.exit(1)\' || exit 11',
    'if test -f package-lock.json || test -f npm-shrinkwrap.json; then npm ci --no-audit --no-fund || exit 12; fi',
    'npm run typecheck --if-present && npm run type-check --if-present || exit 13',
    'npm test || exit 14',
  ];
  const args = ['--host', endpoint, ...containerArgs(name, network, image), '/bin/sh', '-c', commands.join('\n')];
  return runChecks(args, pack.stdout, signal, at, tree, endpoint, name);
}

export function containerArgs(name: string, network: boolean, reference: string, detached = false) {
  // Docker can inject credentials from proxy settings even without an explicit --env.
  const proxies = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'FTP_PROXY'].flatMap(key => ['--env', key + '=', '--env', key.toLowerCase() + '=']);
  return ['run', '--rm', '--pull=never', '--name', name, detached ? '--detach' : '--interactive', '--read-only', '--user', '1000:1000',
    '--network', network ? 'bridge' : 'none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256', '--cpus=2', '--memory=4g',
    '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=3g,mode=1777', '--env', 'HOME=/tmp', '--env', 'CI=true', '--log-driver=none', ...proxies,
    '--entrypoint', '/usr/bin/timeout', reference, '--kill-after=5s', '600'];
}

async function runChecks(args: string[], input: Buffer, signal: AbortSignal, at: number, tree: string, endpoint: string, name: string): Promise<ObjectiveCheck> {
  try {
    await execFileTree(docker, args, { input, env: environment(), signal, timeout: 630000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { at, duration: Date.now() - at, tree, passed: true, summary: 'Docker passed npm test and any typecheck scripts.' };
  } catch (error) {
    const e = error as TreeError;
    if (e.killed || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || signal.aborted) {
      await cli(['--host', endpoint, 'rm', '-f', name]).catch(() => {});
      fail('Docker stopped or exceeded the check time or output limit.');
    }
    if (e.code === 11) fail('Docker verification requires an npm test script at the project root.');
    if (e.code === 12) fail('npm ci failed in Docker. Check the lockfile and network access for dependencies.');
    if (e.code !== 13 && e.code !== 14) fail('The Docker check did not finish. Check the engine, image and ten-minute limit.');
    const summary = (e.code === 13 ? 'Typecheck' : 'npm test') + ' failed.\n' + redactSecrets(failureText(String(e.stdout) + String(e.stderr), 1800)).text;
    return { at, duration: Date.now() - at, tree, passed: false, summary: summary.slice(0, 2000) };
  }
}
