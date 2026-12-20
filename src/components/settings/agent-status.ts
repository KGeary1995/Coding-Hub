import type { AccountConnection } from '../../../shared/accounts';

/**
 * One word for a CLI's state wherever Settings shows it: the agents' cards, an agent's page, Accounts and Local engines
 * (until 2026-12-12 Gemini CLI was "Not installed", "CLI installation needed", "Not detected" and "Not found" by turns).
 */
export const STATUS = { checking: 'Checking', missing: 'Not installed', signedIn: 'Signed in', signIn: 'Sign-in needed', unknown: 'Status unknown' } as const;
export function accountWord(account: AccountConnection | null | undefined): { word: string; tone: 'neutral' | 'success' | 'warning' } {
  if (!account) return { word: STATUS.checking, tone: 'neutral' };
  // Not installed is neutral: an agent you have not installed is not a fault (until 2026-12-13 it was a warning).
  if (!account.installed) return { word: STATUS.missing, tone: 'neutral' };
  return account.state === 'authenticated' ? { word: STATUS.signedIn, tone: 'success' } : account.state === 'not-authenticated' ? { word: STATUS.signIn, tone: 'warning' } : { word: STATUS.unknown, tone: 'neutral' };
}
/** An engine's version as Settings says it: the CLI's own, Checking until it is looked for, else Not installed. */
export const versionWord = (info: { version?: string | null } | undefined) => info?.version || (info ? STATUS.missing : STATUS.checking);
/** A built-in agent switched on whose CLI is not on this computer: its card and its page say so (the switch stays as it is). */
export const onButMissing = (on: boolean, account: AccountConnection | null | undefined) => on && Boolean(account) && !account!.installed;
