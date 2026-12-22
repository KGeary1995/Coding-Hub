import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { containerArgs, dockerEndpoint } from './objective-checks';
import { proposed, sandboxSources } from './objective-project';
import { runSandbox, sandboxPatch, sandboxStep } from './objective-sandbox';

it('confines a worker to an offline disposable container with no mounts from the host', () => {
  const args = containerArgs('trace-worker-' + randomUUID(), false, 'image', true);
  expect(args).toEqual(expect.arrayContaining(['--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user','1000:1000','--pull=never','--rm','--detach','--network','none','--log-driver=none']));
  expect(args.some(arg => /^(--mount|--volume|-v|--privileged|--device)/.test(arg))).toBe(false);
  expect(sandboxStep.safeParse({ command: 'pwd', host: 'local' }).success).toBe(false);
  expect(sandboxStep.safeParse({ result: 'done', files: ['../outside.ts'] }).success).toBe(false);
});

function fixture() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-worker-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, windowsHide: true });
  git('init', '-q');
  for (const name of ['sample.js', 'private-key.ts', 'AGENTS.md', '.env', 'binary.ts']) fs.writeFileSync(path.join(dir, name), name === 'binary.ts' ? '\0' : 'let x = 1;\n');
  git('add', '-f', '.');
  fs.writeFileSync(path.join(dir, 'untracked.ts'), 'untracked');
  return dir;
}

it('filters the input and returns exact literal edits without changing host files', async () => {
  const dir = fixture();
  try {
    const files = await sandboxSources(dir, new AbortController().signal);
    expect([...files.keys()]).toEqual(['sample.js']);
    const before = files.get('sample.js')!;
    for (const next of ['// sample\n' + before, before + '// sample', 'let x = 2;\n', 'let x = 1;']) {
      const [edit] = proposed(dir, [sandboxPatch('sample.js', before, next)]);
      expect(edit.next).toBe(next);
    }
    expect(() => sandboxPatch('sample.js', before, before)).toThrow();
    expect(() => sandboxPatch('sample.js', before, 'x'.repeat(7000))).toThrow();
    expect(() => sandboxPatch('secrets.js', undefined, 'x')).toThrow();
    expect(fs.readFileSync(path.join(dir, 'sample.js'), 'utf8')).toBe(before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it.runIf(process.env.TRACE_WORKER_SMOKE === '1')('runs edits and commands offline in real Docker, discards unlisted files and cleans up after cancellation', async () => {
  const endpoint = await dockerEndpoint(false);
  const dir = fixture();
  const list = () => execFileSync('docker', ['--host', endpoint, 'ps', '-aq', '--filter', 'name=trace-worker-'], { encoding: 'utf8', windowsHide: true });
  const previous = list();
  try {
    let calls = 0;
    const choice = await runSandbox(dir, endpoint, true, new AbortController().signal, async (files, observations) => {
      expect(files).toBe('sample.js');
      if (!calls++) return { command: 'set -e; test "$(id -u)" = 1000; test ! -e /var/run/docker.sock; test ! -e .git; test ! -e untracked.ts; test ! -e /sys/class/net/eth0; test -z "$HTTP_PROXY"; sed -i s/1/2/ sample.js; touch ignored.ts; node --check sample.js; cat sample.js' };
      expect(observations).toContain('"exit":0');
      expect(observations).toContain('let x = 2;');
      return { result: 'syntax checked', files: ['sample.js'] };
    }, () => {});
    expect(choice).toEqual({ result: 'syntax checked', changes: [{ path: 'sample.js', before: 'let x = 1;\n', after: 'let x = 2;\n' }] });
    expect(fs.readFileSync(path.join(dir, 'sample.js'), 'utf8')).toBe('let x = 1;\n');
    expect(fs.existsSync(path.join(dir, 'ignored.ts'))).toBe(false);
    const controller = new AbortController();
    await expect(runSandbox(dir, endpoint, false, controller.signal, async () => {
      setTimeout(() => controller.abort(), 700);
      return { command: 'sleep 30' };
    }, () => {})).rejects.toThrow();
    expect(list()).toBe(previous);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 120000);
