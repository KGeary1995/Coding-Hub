import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { GEMINI_INSTALL, type AccountConnection, type AccountProvider } from '../../../shared/accounts';
import { freshHostEnvironment, findExecutable, probeCLI, checkAuthentication, type Executable } from './discovery';
import { atLeast } from './attention';
import { HubError } from './engine-adapter';
import { findReady } from '../agents/agents';
import { readyAgent } from '../../../shared/agent-catalog';
/** Each CLI's install page (Gemini CLI's from 2026-12-13: Google's getting started page, checked that day). */
export const INSTALL_GUIDES: Record<AccountProvider, string | null> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli/',
  gemini: GEMINI_INSTALL.page,
  github: 'https://cli.github.com/',
  hermes: null,
};
/** agy has no login command: started plainly, it asks to sign in when it is not. Hermes' `portal` signs in to Nous Portal and picks a model. */
export const LOGIN_ARGUMENTS: Record<AccountProvider, string[]> = { claude: ['auth', 'login'], codex: ['login'], gemini: [], github: ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'], hermes: ['portal'] };
/**
 * What `hermes status` says (Hermes Agent 0.23.6, 2026-12-06): its model, the provider that runs it, and the providers it
 * is signed in to (`Providers: Nous Portal, AWS Bedrock`), and no key or token. Only those three lines are read.
 */
export function hermesSignIn(output: string): Pick<AccountConnection, 'state' | 'message'> {
  const line = (name: string) => new RegExp(`^\\s*${name}:[ \\t]*(.+)$`, 'm').exec(output)?.[1]?.trim().slice(0, 200) ?? '';
  const model = line('Model'); const provider = line('Provider'); const providers = line('Providers');
  if (providers && !/^none\b/i.test(providers)) return { state: 'authenticated', message: `Hermes is signed in to ${providers}.${model ? ` It uses ${model}${provider ? ` through ${provider}` : ''}; change it with hermes model.` : ''}` };
  return { state: 'unknown', message: 'Hermes did not say it is signed in to a provider. Connect runs hermes portal to sign in to Nous Portal (or run hermes setup in a terminal).' };
}
/**
 * A problem `hermes status --full` reports with the sign-in (Hermes Agent 0.23.6): Nous Portal's entitlement lines
 * (nous_account.py: no usable paid credits, credits exhausted, paused, a plan without paid access, no subscription), as
 * Hermes words them, and, when its model runs through AWS Bedrock, what a failing Bedrock chat asks for. Null when none.
 */
export function hermesWarning(full: string, provider = hermesProvider(full)): string | null {
  const lines = full.split(/\r?\n/).map((line) => line.trim());
  const nous = lines.find((line) => /Nous Portal (account has no|credits are exhausted|access is paused|plan does not include)|current Nous Portal plan does not include|no active subscription or usable credits/i.test(line));
  const said = nous ? `Hermes says: ${nous.slice(0, 400)}` : '';
  const bedrock = /bedrock/i.test(provider) ? `Hermes' model runs through AWS Bedrock. If its chats fail asking for pip install "botocore[crt]", that is Hermes' own Python missing a package: run hermes model to pick another provider (Nous Portal), or install it into Hermes.` : '';
  return [said, bedrock].filter(Boolean).join(' ') || null;
}
/** The provider line of `hermes status` ("Provider:     AWS Bedrock"), or empty. */
export const hermesProvider = (status: string) => /^\s*Provider:[ \t]*(.+)$/m.exec(status)?.[1]?.trim().slice(0, 100) ?? '';
export function githubAuthentication(stdout: string, stderr: string, exitCode: number | null): AccountConnection['state'] {
  // gh lists every stored account; judge only the active one so a stale secondary token does not mask a working login.
  const all = stdout + '\n' + stderr; const blocks = all.split(/\n(?=\s*[✓X!]\s)/); const active = blocks.find((block) => /active account:\s*true/i.test(block));
  const text = active ?? all;
  if (/not logged (?:in|into)|token[^\n]*invalid|failed to log in|authentication failed/i.test(text)) return 'not-authenticated';
  // gh exits 1 when any stored account fails, even if the active one works.
  if ((exitCode === 0 || active) && /logged in to github\.com/i.test(text)) return 'authenticated';
  return 'unknown';
}
export async function findGitHub(environment?: Record<string, string>): Promise<Executable> {
  const env = environment ?? await freshHostEnvironment(); const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  for (const directory of env[pathKey].split(path.delimiter).filter(Boolean)) {
    const file = path.join(directory.replace(/^"|"$/g, ''), process.platform === 'win32' ? 'gh.exe' : 'gh');
    try { await access(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK); if (!(await stat(file)).isFile()) continue; return { file, prefixArgs: [], extraEnv: {}, displayPath: file }; } catch { /* Try next PATH entry. */ }
  }
  throw new HubError('GITHUB_CLI_NOT_FOUND', 'GitHub CLI (gh) is not installed or not on PATH. Open the installation guide, install it, and refresh.');
}
/** `hermes`: the Hermes Agent program the person confirmed (as plan limits run it); without one it is found as the ready-made agent is. */
export async function inspectAccount(provider: AccountProvider, environment?: Record<string, string>, hermes?: Executable): Promise<{ connection: AccountConnection; executable: Executable | null }> {
  const connection: AccountConnection = { provider, installed: false, executable: null, version: null, state: 'unknown', message: 'Checking local CLI…', canLogin: false, checkedAt: new Date().toISOString() };
  try {
    const env = environment ?? await freshHostEnvironment();
    const executable = provider === 'github' ? await findGitHub(env) : provider === 'hermes' ? hermes ?? (await findReady(readyAgent('hermes')!, env)).executable : await findExecutable(provider, env);
    const [version, help] = await Promise.all([probeCLI(executable, ['--version'], env), probeCLI(executable, ['--help'], env)]);
    if (version.exitCode !== 0 || help.exitCode !== 0) throw new HubError('ACCOUNT_CLI_FAILED', 'CLI health check failed or timed out. Repair its installation and refresh.');
    connection.installed = true; connection.executable = executable.displayPath; connection.version = (version.stdout + '\n' + version.stderr).trim().split(/\r?\n/)[0].slice(0, 120);
    const helpText = help.stdout + '\n' + help.stderr;
    if (provider === 'github') {
      const result = await probeCLI(executable, ['auth', 'status', '--hostname', 'github.com'], env);
      connection.state = result.timedOut ? 'unknown' : githubAuthentication(result.stdout, result.stderr, result.exitCode);
      connection.message = connection.state === 'authenticated' ? 'GitHub CLI reports a configured login for github.com.' : connection.state === 'not-authenticated' ? 'Sign in to GitHub using its browser login flow.' : 'GitHub authentication could not be verified. Check connectivity or sign in again.';
      connection.canLogin = /^\s*auth\b/m.test(helpText);
    } else if (provider === 'hermes') {
      const [result, full] = await Promise.all([probeCLI(executable, ['status'], env), probeCLI(executable, ['status', '--full'], env)]);
      Object.assign(connection, result.timedOut ? { state: 'unknown', message: 'Hermes did not answer hermes status in time. Refresh to try again.' } : hermesSignIn(result.stdout));
      const warning = result.timedOut ? null : hermesWarning(full.stdout, hermesProvider(result.stdout)); if (warning) connection.warning = warning;
      connection.canLogin = /^\s*portal\b/m.test(helpText);
    } else {
      // The version decides whether agy can answer /usage itself (discovery's GEMINI_USAGE_COMMAND); without it Gemini stayed unknown.
      const authentication = await checkAuthentication(provider, executable, helpText, env, connection.version);
      connection.state = authentication.state; connection.message = authentication.message;
      // agy signs in when it starts (it has no login command); its setup asks which account and billing to use.
      connection.canLogin = provider === 'gemini' || new RegExp(`^\\s*${provider === 'claude' ? 'auth' : 'login'}\\b`, 'm').test(helpText);
      if (provider === 'gemini' && env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true' && !atLeast(connection.version, 1, 6, 1)) connection.canLogin = false;
      else if (provider === 'gemini' && connection.state !== 'authenticated') connection.message = `${connection.state === 'not-authenticated' ? 'Gemini is not signed in.' : 'Gemini did not report a sign-in.'} Connect starts it to sign in: choose your Google account, then the free or individual option. Google Cloud and Pay As You Go ask for a Cloud project, and quitting at that step leaves Gemini signed out.`;
      else if (!connection.canLogin) connection.message += ' This version does not advertise the supported login command. Update the CLI or sign in from your system terminal.';
    }
    return { connection, executable };
  } catch (error) { connection.message = error instanceof HubError ? error.message : 'The CLI could not be inspected. Install it and refresh.'; return { connection, executable: null }; }
}
