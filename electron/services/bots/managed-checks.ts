import type { ManagedProvider, ObjectiveCheck } from '../../../shared/team-ops';
import { HubError } from '../cli/engine-adapter';
import { failureText } from '../workbench/failure-text';
import { redactSecrets } from './threats';
import { npmCommands, packTree } from './objective-checks';
import { managedAccount } from './managed-accounts';

const fail = (message: string): never => { throw new HubError('MANAGED_CHECK', message); };
const path = '/tmp/trace.pack';
const timeout = 600000;

/** Transfer the reviewed tree alone. A separate, disposable guest runs each attempt. */
export async function managedCheck(provider: ManagedProvider, endpoint: string, dir: string, tree: string, network: boolean, cancel: AbortSignal): Promise<ObjectiveCheck> {
  const account = managedAccount(provider);
  if (account.endpoint !== endpoint) return fail('The sandbox account changed. Review a new objective.');
  const at = Date.now();
  const pack = await packTree(dir, tree, cancel);
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(timeout)]);
  // Bound what the SDK buffers, including output from install scripts. Keep the original exit status.
  const script = ['export CI=true', '(', 'exec < ' + path + ' || exit 10', npmCommands(pack.unpack),
    ') > /tmp/trace.log 2>&1', 'result=$?', 'tail -c 16384 /tmp/trace.log', 'exit "$result"'].join('\n');
  let stop: (() => Promise<unknown>) | undefined;
  try {
    signal.throwIfAborted();
    let code: number; let output: string;
    if (account.provider === 'e2b') {
      const { Sandbox, CommandExitError } = await import('e2b');
      const guest = await Sandbox.create({ apiKey: account.apiKey, domain: 'e2b.app', apiUrl: 'https://api.e2b.app',
        timeoutMs: timeout, allowInternetAccess: network, requestTimeoutMs: 30000, signal });
      stop = () => guest.kill({ requestTimeoutMs: 15000 });
      signal.throwIfAborted();
      await guest.files.write(path, Uint8Array.from(pack.input).buffer, { signal });
      const result = await guest.commands.run(script, { signal, timeoutMs: timeout }).catch(error => {
        if (error instanceof CommandExitError) return error;
        throw error;
      });
      code = result.exitCode; output = result.stdout;
    } else {
      const { Sandbox } = await import('@vercel/sandbox');
      const guest = await Sandbox.create({ token: account.token, projectId: account.projectId, teamId: account.teamId,
        runtime: 'node22', timeout, networkPolicy: network ? 'allow-all' : 'deny-all', signal });
      stop = () => guest.stop({ signal: AbortSignal.timeout(15000) });
      signal.throwIfAborted();
      await guest.writeFiles([{ path, content: pack.input }], { signal });
      const result = await guest.runCommand({ cmd: '/bin/sh', args: ['-c', script], signal });
      code = result.exitCode; output = await result.stdout({ signal });
    }
    signal.throwIfAborted();
    if (code === 11) return fail('Add an npm test script at the project root.');
    if (code === 12) return fail('npm ci failed. Check the lockfile and sandbox network settings.');
    if (![0, 13, 14].includes(code)) return fail('The sandbox could not run the checks. Verify Git, Node and npm are available.');
    const summary = code === 0 ? 'Sandbox passed npm test and any typecheck scripts.' :
      (code === 13 ? 'Typecheck' : 'npm test') + ' failed.\n' + redactSecrets(failureText(output, 1800)).text;
    return { at, duration: Date.now() - at, tree, passed: code === 0, summary: summary.slice(0, 2000) };
  } catch (error) {
    if (error instanceof HubError) throw error;
    return fail(signal.aborted ? 'Sandbox stopped or reached the ten-minute limit.' : 'Sandbox check failed. Check provider access, quota and connectivity.');
  } finally {
    if (stop) await stop().catch(() => fail('Could not confirm sandbox shutdown. Check the provider dashboard. The guest has a ten-minute limit.'));
  }
}
