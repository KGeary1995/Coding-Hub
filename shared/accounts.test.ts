import { describe, expect, it } from 'vitest';
import { nameAccount } from './accounts';

const id = '11111111-1111-4111-8111-111111111111';
/** As Claude Code 2.1.354 wrote it (2026-12-24). */
const expired = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';

describe('nameAccount', () => {
  it('says which account a sign-in error is about, for each CLI', () => {
    expect(nameAccount(expired, 'claude', id, 'Work')).toBe(`${expired}. This agent uses the Claude Code account “Work”. Connect it in Settings → Accounts.`);
    expect(nameAccount('Not logged in', 'codex', id, 'Team')).toBe('Not logged in. This agent uses the Codex account “Team”. Connect it in Settings → Accounts.');
    expect(nameAccount('You are not signed in.', 'gemini')).toBe('You are not signed in. This agent uses Gemini CLI’s default account. Connect it in Settings → Accounts.');
  });
  it('tells the default sign-in from the profile whose name its channels show, and keeps an email out', () => {
    expect(nameAccount(expired, 'claude', undefined, 'Personal')).toContain('Claude Code’s default account (shown as Personal).');
    expect(nameAccount(expired, 'claude', undefined, 'someone@example.com')).toContain('Claude Code’s default account. Connect');
  });
  it('leaves every other error, agent and unknown profile alone', () => {
    for (const error of ['Stopped.', 'API Error: 429 rate_limit_error', 'Fixed the login form, then npm ERR! code 1', 'src/author.ts not found']) expect(nameAccount(error, 'claude', id, 'Work')).toBe(error);
    expect(nameAccount('Not logged in', 'custom', id, 'Work')).toBe('Not logged in');
    expect(nameAccount('Not logged in', 'claude', id)).toBe('Not logged in');
  });
  it('knows the words the CLIs use', () => {
    for (const error of ['Invalid API key · Please run /login', 'OAuth token has expired', 'API Error: 401 {"type":"error"}', 'unexpected status 401 Unauthorized', 'Your access token could not be refreshed. Please log out and sign in again.']) expect(nameAccount(error, 'claude', id, 'Work')).toContain('“Work”');
  });
});
