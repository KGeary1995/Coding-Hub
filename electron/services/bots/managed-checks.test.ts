import { afterEach, expect, it, vi } from 'vitest';
import { managedCheck } from './managed-checks';

const mocks = vi.hoisted(() => ({ create: vi.fn(), pack: vi.fn() }));
vi.mock('e2b', () => ({ Sandbox: { create: mocks.create }, CommandExitError: class extends Error {} }));
vi.mock('@vercel/sandbox', () => ({ Sandbox: { create: mocks.create } }));
vi.mock('./managed-accounts', () => ({ managedAccount: (provider: string) => ({ provider, endpoint: 'approved' }) }));
vi.mock('./objective-checks', async importOriginal => ({ ...await importOriginal<typeof import('./objective-checks')>(), packTree: mocks.pack }));
afterEach(() => vi.resetAllMocks());

for (const provider of ['e2b', 'vercel'] as const) {
  const check = () => managedCheck(provider, 'approved', '/fixture', 'tree', false, new AbortController().signal);
  it(provider + ' sends only the pack, disables network by default and closes after checking', async () => {
    const stop = vi.fn(async () => {}); const write = vi.fn(); const run = vi.fn(async () => ({ exitCode: 0, stdout: async () => '' }));
    const input = Buffer.from('fixture');
    mocks.pack.mockResolvedValue({ input, unpack: 'git unpack-objects' });
    mocks.create.mockResolvedValue({ files: { write }, commands: { run }, kill: stop, writeFiles: write, runCommand: run, stop });
    await expect(check()).resolves.toMatchObject({ tree: 'tree', passed: true });
    expect(mocks.create.mock.calls[0][0]).toMatchObject(provider === 'e2b' ? { allowInternetAccess: false } : { networkPolicy: 'deny-all' });
    if (provider === 'e2b') expect(Buffer.from(write.mock.calls[0][1])).toEqual(input);
    else expect(write.mock.calls[0][0]).toEqual([{ path: '/tmp/trace.pack', content: input }]);
    expect(JSON.stringify(run.mock.calls)).toContain('npm test'); expect(stop).toHaveBeenCalledOnce();
  });
  it(provider + ' refuses a changed account and does not expose provider errors on upload failure', async () => {
    await expect(managedCheck(provider, 'other', '/fixture', 'tree', true, new AbortController().signal)).rejects.toThrow('account changed');
    expect(mocks.pack).not.toHaveBeenCalled();
    const stop = vi.fn(async () => {}); const write = vi.fn().mockRejectedValue(new Error('private API response'));
    mocks.pack.mockResolvedValue({ input: Buffer.from('fixture'), unpack: 'git unpack-objects' });
    mocks.create.mockResolvedValue({ files: { write }, kill: stop, writeFiles: write, stop });
    await expect(check()).rejects.toThrow('Check provider access'); expect(stop).toHaveBeenCalledOnce();
  });
}
