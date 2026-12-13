import { describe, expect, it } from 'vitest';
import { accountWord, STATUS, versionWord } from './agent-status';
import type { AccountConnection } from '../../../shared/accounts';

const connection = (extra: Partial<AccountConnection>) => ({ provider: 'gemini', installed: true, state: 'authenticated', canLogin: true, message: '', ...extra }) as AccountConnection;

describe('one word for a CLI’s state across Settings', () => {
  it('says Checking, Not installed, Signed in, Sign-in needed or Status unknown, and nothing else', () => {
    expect(accountWord(undefined)).toEqual({ word: 'Checking', tone: 'neutral' });
    expect(accountWord(connection({ installed: false, state: 'not-authenticated' }))).toEqual({ word: 'Not installed', tone: 'warning' });
    expect(accountWord(connection({}))).toEqual({ word: 'Signed in', tone: 'success' });
    expect(accountWord(connection({ state: 'not-authenticated' }))).toEqual({ word: 'Sign-in needed', tone: 'warning' });
    expect(accountWord(connection({ state: 'unknown' as AccountConnection['state'] }))).toEqual({ word: 'Status unknown', tone: 'neutral' });
  });
  it('says a version the way Accounts and Local engines do', () => {
    expect(versionWord(undefined)).toBe(STATUS.checking); expect(versionWord({ version: null })).toBe(STATUS.missing); expect(versionWord({ version: '2.1.0' })).toBe('2.1.0');
  });
});
