import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HubError } from '../cli/engine-adapter';
import { execFileTree } from '../repository/process-tree';
import { containerArgs, docker, dockerEndpoint, dockerEnvironment, localImage } from './objective-checks';
import { ordinary, patch, proposed, sandboxSources } from './objective-project';
import { redactSecrets } from './threats';

function fail(message: string): never { throw new HubError('OBJECTIVE_SANDBOX', message); }
export const sandboxStep = z.union([
  z.object({ command: z.string().min(1).max(3900) }).strict(),
  z.object({ result: z.string().min(1).max(3000), files: z.array(z.string().max(320).refine(ordinary)).max(6) }).strict(),
  z.object({ blocked: z.string().min(1).max(1000) }).strict(),
]);
type Step = z.infer<typeof sandboxStep>;

/** Only Docker executes this constant program. Commands and file contents are data on stdin, never host arguments. */
const guest = String.raw`
const fs = require('node:fs'), path = require('node:path');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const root = '/tmp/project';
if (input.sources) {
  fs.mkdirSync(root);
  for (const [name, text] of input.sources) {
    const file = path.resolve(root, name);
    if (!file.startsWith(root + '/')) process.exit(2);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { flag: 'wx' });
  }
} else if (input.command) {
  const run = require('node:child_process').spawnSync('/bin/sh', ['-c', input.command], {
    cwd: root, timeout: 30000, maxBuffer: 65536, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore','pipe','pipe']
  });
  if (run.error) process.exit(3);
  process.stdout.write(JSON.stringify({ exit: run.status ?? -1, output: (run.stdout + '\n' + run.stderr).slice(-6000) }));
} else {
  const contents = input.files.map(name => {
    const file = path.resolve(root, name);
    const stat = fs.lstatSync(file);
    if (!file.startsWith(root + '/') || fs.realpathSync(file) !== file || !stat.isFile() || stat.nlink !== 1 || stat.size > 524288) process.exit(4);
    return fs.readFileSync(file, 'utf8');
  });
  process.stdout.write(JSON.stringify(contents));
}
`;

/** Reduce each guest file to one bounded, unique literal edit for the existing review pipeline. */
export function sandboxPatch(name: string, old: string | undefined, next: string) {
  if (!ordinary(name) || next.includes('\uFFFD') || !next.trim() || next.includes('\0') || redactSecrets(next).redacted || old === next)
    fail('Export only changed ordinary text files without sensitive data.');
  const original = old ?? '';
  let start = 0, end = 0;
  while (start < original.length && original[start] === next[start]) start++;
  while (end < Math.min(original.length, next.length) - start && original.at(-1 - end) === next.at(-1 - end)) end++;
  // Include context for the reviewer even for a one-character edit.
  start = Math.max(0, start - 80); end = Math.max(0, end - 80);
  let before = original.slice(start, original.length - end);
  for (let context = 24; original && (!before || original.indexOf(before) !== original.lastIndexOf(before)); context *= 2) {
    start = Math.max(0, start - context); end = Math.max(0, end - context);
    before = original.slice(start, original.length - end);
  }
  const result = patch.safeParse({ path: name, before, after: next.slice(start, next.length - end) });
  if (!result.success || !before && old !== undefined) fail('Use a smaller edit with unique surrounding text.');
  return result.data;
}

const observation = z.object({ exit: z.number().int(), output: z.string().max(6000) }).strict();
export async function runSandbox(dir: string, endpoint: string, edit: boolean, signal: AbortSignal,
  decide: (files: string, observations: string) => Promise<Step>, current: () => void) {
  if (!endpoint || await dockerEndpoint(false) !== endpoint) fail('Select the approved local Docker context and try again.');
  const image = await localImage(endpoint);
  const sources = await sandboxSources(dir, signal);
  const name = 'trace-worker-' + randomUUID();
  const call = async (args: string[], data?: unknown) => {
    current(); signal.throwIfAborted();
    const result = await execFileTree(docker, ['--host', endpoint, ...args], { env: dockerEnvironment(), signal, windowsHide: true,
      timeout: 45000, maxBuffer: 8 * 1024 * 1024, ...(data ? { input: Buffer.from(JSON.stringify(data)) } : {}) })
      .catch(() => fail('The offline worker stopped. Check Docker, command limits and export paths. No unreviewed files were copied.'));
    current(); signal.throwIfAborted();
    return result.stdout.toString('utf8');
  };
  const execute = async (data: unknown) => {
    const raw = await call(['exec', '--interactive', name, '/usr/local/bin/node', '-e', guest], data);
    try { return JSON.parse(raw || 'null') as unknown; } catch { return fail('Invalid worker output.'); }
  };
  let evidence = '';
  try {
    await call([...containerArgs(name, false, image, true), 'sleep', '600']);
    await execute({ sources: [...sources] });
    const files = [...sources.keys()].join('\n').slice(0, 16000);
    for (let i = 0; i < 10; i++) {
      const step = sandboxStep.parse(await decide(files, evidence));
      current(); signal.throwIfAborted();
      if ('blocked' in step) return step;
      if ('command' in step) {
        const result = observation.parse(await execute(step));
        evidence = (evidence + '\n' + JSON.stringify({ command: redactSecrets(step.command).text, exit: result.exit, output: redactSecrets(result.output).text })).slice(-12000);
        continue;
      }
      if (!edit && step.files.length) fail('A read-only assignment cannot export changes.');
      const contents = step.files.length ? z.array(z.string().max(524288)).length(step.files.length).parse(await execute({ files: step.files })) : [];
      const changes = step.files.map((file, index) => sandboxPatch(file, sources.get(file), contents[index]));
      const edits = proposed(dir, changes);
      if (edits.some((item, index) => item.next !== contents[index] || item.content !== (sources.get(item.name) ?? '')))
        fail('The source changed during the sandbox run. Review the worktree.');
      return { result: step.result, changes };
    }
    return fail('The sandbox worker reached its step limit.');
  } finally {
    await execFileTree(docker, ['--host', endpoint, 'rm', '-f', name], { env: dockerEnvironment(), timeout: 15000, windowsHide: true, maxBuffer: 65536 })
      .catch(() => fail('Could not confirm worker removal. Check local Docker. The worker has a ten-minute lifetime.'));
  }
}
