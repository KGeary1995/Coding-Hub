/** Gemini is Google's Gemini CLI (`agy`), from 1.43.0. */
/**
 * How Gemini CLI (`agy`) is installed, as Google's own page says it (https://antigravity.google/docs/getting-started?tab=cli,
 * checked 2026-12-13): its installer script for macOS and Linux, and for PowerShell on Windows. Accounts shows the line and
 * opens the page (until 2026-12-13 it had neither for Gemini, and Agents' How to install led nowhere).
 */
export const GEMINI_INSTALL = { page: 'https://antigravity.google/docs/getting-started?tab=cli', mac: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', windows: 'irm https://antigravity.google/cli/install.ps1 | iex' } as const;
/** `hermes`: Hermes Agent (Nous Research), a ready-made custom agent (shared/agent-catalog.ts): checked and listed only once that agent is added and turned on here. */
export type AccountProvider = 'claude' | 'codex' | 'gemini' | 'github' | 'hermes';
/** The choice of no named profile, in every account list (a channel's, a bot's, Accounts'): the sign-in the CLI already has. */
export const DEFAULT_ACCOUNT = 'Default account (the CLI’s own sign-in)';
export const PROFILE_PROVIDERS = ['claude','codex','gemini','hermes'] as const;
export type ProfileProvider = typeof PROFILE_PROVIDERS[number];
export const PROFILE_NAME = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', hermes: 'Hermes' } as const;
/** Existing registries have no provider field. Their profiles belong to Claude. */
export interface ClaudeAccountProfile { provider?: ProfileProvider; id: string; name: string; createdAt: string }
/** What a Claude sign-in is called on its channels, and which of the account colours it gets. */
export interface AccountLabel { name: string; tone: number }
/**
 * `sameAccount`: named profiles signed in to one Claude account (its email and organization, and the profiles' names), so they share its
 * limits; usually a profile meant for another account that the browser signed in to the one it already had.
 */
export interface AccountLabels { default: AccountLabel | null; /** The named profile on the default Claude sign-in's account, when there is one. */ defaultProfile?: string; profiles: Record<string, AccountLabel>; sameAccount?: { email: string; organization: string | null; names: string[] }[] }
export interface AccountConnection {
  profileId?: string;
  provider: AccountProvider;
  installed: boolean;
  executable: string | null;
  version: string | null;
  state: 'authenticated' | 'not-authenticated' | 'unknown';
  message: string;
  canLogin: boolean;
  checkedAt: string;
  /** A problem the CLI reports with a working sign-in (Hermes: Nous Portal credits used up, or a provider it cannot reach), shown under the account. */
  warning?: string;
}
export type AccountRequest = { action: 'status'; profileId?: string } | { action: 'profile-list' } | { action: 'labels' } | { action: 'profile-create'; provider?: ProfileProvider; name: string } | { action: 'profile-rename'; profileId: string; name: string } | { action: 'login'; provider: AccountProvider; profileId?: string; cols: number; rows: number } | { action: 'stop'; runId?: string } | { action: 'write'; runId: string; data: string } | { action: 'resize'; runId: string; cols: number; rows: number } | { action: 'install-guide'; provider: AccountProvider };
export interface AccountLogin { profileId?: string; runId: string; provider: AccountProvider }
export type AccountEvent = (AccountLogin & { type: 'started' }) | (AccountLogin & { type: 'data'; data: string }) | (AccountLogin & { type: 'exit'; exitCode: number });
export type AccountResponse = AccountConnection[] | ClaudeAccountProfile[] | ClaudeAccountProfile | AccountLabels | AccountLogin | null;
/** What Claude Code, Codex and Gemini CLI say when their sign-in is missing or has run out. Narrower than SIGN_IN (productivity.ts), which any mention of a login matches. */
const SIGNED_OUT = /failed to authenticate|\bnot (?:logged|signed) in\b|\brun \/login\b|\b(?:log|sign) ?in again\b|\btoken (?:has |is )?expired\b|\b401 unauthorized\b|\bapi error: 401\b/i;
/**
 * A sign-in error with the account it is about, since the CLI does not say which: signing in to another one changes
 * nothing. `name`: the profile's, or for the default sign-in what its channels show (labels()), which is the name of a
 * profile on the same account; an email stays out, as errors also go to Discord. On the error's last line, which a
 * bot's page and the tile's closed strip show.
 */
export function nameAccount(error: string, engine: string, profileId?: string | null, name?: string): string {
  if ((engine !== 'claude' && engine !== 'codex' && engine !== 'gemini') || !SIGNED_OUT.test(error) || (profileId && !name)) return error;
  const cli = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' }[engine];
  const account = profileId ? `the ${cli} account “${name}”` : `${cli}’s default account${name && !name.includes('@') ? ` (shown as ${name})` : ''}`;
  return `${error.trimEnd().replace(/([^.!?])$/, '$1.')} This agent uses ${account}. Connect it in Settings → Accounts.`;
}
