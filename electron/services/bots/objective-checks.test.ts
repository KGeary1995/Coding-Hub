import { afterEach, expect, it, vi } from 'vitest';
import * as processes from '../repository/process-tree';
import { dockerCheck, dockerEndpoint } from './objective-checks';

afterEach(() => vi.restoreAllMocks());

it('allows only local sockets for local checks and a named SSH context for remote checks', async () => {
  const run = vi.spyOn(processes, 'execFileTree');
  const answer = (host: string) => run.mockResolvedValueOnce({ stdout: Buffer.from(host), stderr: Buffer.alloc(0) });
  for (const local of ['unix:///var/run/docker.sock', 'npipe:////./pipe/dockerDesktopLinuxEngine']) {
    answer(local); expect(await dockerEndpoint(false)).toBe(local);
    answer(local); await expect(dockerEndpoint(true)).rejects.toThrow(/SSH/);
  }
  answer('ssh://build@worker:2222'); expect(await dockerEndpoint(true)).toBe('ssh://build@worker:2222');
  expect(run.mock.calls.at(-1)?.[1]).toContain('trace-cloud');
  answer('ssh://worker'); await expect(dockerEndpoint(false)).rejects.toThrow(/local/);
  answer('tcp://remote:2375'); await expect(dockerEndpoint(true)).rejects.toThrow(/SSH/);
  answer('ssh://user:pass@worker'); await expect(dockerEndpoint(true)).rejects.toThrow(/SSH/);
});

it('refuses drift before packing or sending the repository', async () => {
  const run = vi.spyOn(processes, 'execFileTree').mockResolvedValue({ stdout: Buffer.from('ssh://another-host'), stderr: Buffer.alloc(0) });
  await expect(dockerCheck('.', 'a'.repeat(40), 'ssh://approved', true, false, new AbortController().signal)).rejects.toThrow(/changed/);
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0][1].slice(0, 2)).toEqual(['context', 'inspect']);
});
