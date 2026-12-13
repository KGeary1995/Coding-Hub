import { describe, expect, it } from 'vitest';
import { channelState, resetText, STATE_WORD, stateTone, taskFlag } from './state';
import { approvalKeys } from '../shared/terminal-approval';
import { sessionTopic } from '../shared/channel-name';
import { PHONE_ACCESS_PLACE, OTHER_COMPUTERS_PLACE, SETTINGS_SECTIONS } from '../shared/settings-index';

const channel = (more: Partial<Parameters<typeof channelState>[0]> = {}) => ({ attention: null, running: true, engine: 'claude' as const, ...more });

describe('a channel’s state word on the phone', () => {
  it('says Working only while a turn is under way, and Ready between turns', () => {
    expect(STATE_WORD[channelState(channel())]).toBe('Working');
    expect(STATE_WORD[channelState(channel({ ready: true }))]).toBe('Ready');
    expect(stateTone(channel())).toBe('claude'); expect(stateTone(channel({ ready: true }))).toBe('ready');
  });
  it('puts Needs you, Replied, Failed and Idle before it, as the tiles do', () => {
    expect(channelState(channel({ attention: 'Claude needs your permission to use Bash', ready: true }))).toBe('waiting');
    // A hierarchy Round Table's plan at review is Needs you, as on the tile; a discussion's "Your turn" is only Ready.
    expect(STATE_WORD[channelState(channel({ review: true, done: true }))]).toBe('Needs you');
    expect(channelState(channel({ done: true, ready: true }))).toBe('done'); expect(STATE_WORD.done).toBe('Replied');
    expect(channelState(channel({ running: false, failed: 'exit 1' }))).toBe('failed');
    expect(channelState(channel({ running: false }))).toBe('idle');
  });
});

describe('Allow and Deny on a terminal channel’s approval', () => {
  it('answer Claude Code and Codex with their own list: Enter takes Yes, Esc is their No', () => {
    expect(approvalKeys('claude', 'Claude needs your permission to use Bash')).toEqual({ allow: '\r', deny: '\x1b', known: true });
    expect(approvalKeys('codex', 'Approval requested: npm test')).toEqual({ allow: '\r', deny: '\x1b', known: true });
    expect(approvalKeys('codex', 'Codex wants to edit src/app.ts')).toEqual({ allow: '\r', deny: '\x1b', known: true });
  });
  it('fall back to y or n and Enter where the prompt’s keys are not known', () => {
    expect(approvalKeys('gemini', 'Approve Bash: git status')).toEqual({ allow: 'y\r', deny: 'n\r', known: false });
    expect(approvalKeys('custom', 'Approval requested: deploy')).toEqual({ allow: 'y\r', deny: 'n\r', known: false });
  });
  it('are not offered for a question, a plain terminal or nothing to answer', () => {
    expect(approvalKeys('claude', 'Which database should I use?')).toBeNull();
    expect(approvalKeys('gemini', 'Gemini has a question for you.')).toBeNull();
    expect(approvalKeys('codex', 'Agent turn complete')).toBeNull();
    expect(approvalKeys('shell', 'Approval requested: npm test')).toBeNull();
    expect(approvalKeys('claude', null)).toBeNull();
  });
});

describe('a task’s flag, on Needs you and on its card', () => {
  it('names why it needs the person, and nothing for one that does not', () => {
    expect(taskFlag({ status: 'review' })).toBe('ready for review');
    expect(taskFlag({ status: 'working', outcome: 'stopped' })).toBe('channel stopped');
    expect(taskFlag({ status: 'working', outcome: 'quiet' })).toBe('gone quiet');
    expect(taskFlag({ status: 'working', outcome: 'finished' })).toBeNull();
    expect(taskFlag({ status: 'working' })).toBeNull(); expect(taskFlag({ status: 'todo', outcome: 'failed' })).toBeNull();
  });
});

describe('when a plan limit resets', () => {
  const now = Date.parse('2026-12-12T10:00:00.000Z');
  it('says it in minutes, hours, then a day and time', () => {
    expect(resetText('2026-12-12T10:40:00.000Z', now)).toBe('resets in 40 min');
    expect(resetText('2026-12-12T15:00:00.000Z', now)).toBe('resets in 5 h');
    expect(resetText('2026-12-15T09:00:00.000Z', now)).toMatch(/^resets \S+/);
    expect(resetText('2026-12-12T09:00:00.000Z', now)).toBe('resets now');
  });
  it('keeps a time the CLI words itself, and says nothing without one', () => {
    expect(resetText('Oct 31 at 7:59am', now)).toBe('resets Oct 31 at 7:59am'); expect(resetText(null, now)).toBe('');
  });
});

describe('a channel’s topic', () => {
  it('is never a program’s path, which a terminal shows before its CLI names it', () => {
    for (const title of ['C:\\Program Files\\nodejs\\node.exe', '/usr/bin/node', 'node.exe', 'C:\\Windows\\System32\\cmd.exe']) expect(sessionTopic(title, 'codex', 'tour-project'), title).toBeNull();
    for (const title of ['Fix the login bug', '/review the diff', '.env handling', 'Run tests.exe now']) expect(sessionTopic(title, 'claude', 'tour-project'), title).toBe(title);
  });
});

describe('where the phone sends a person in the computer’s Settings', () => {
  it('names the section the computer has, from one place', () => {
    const section = SETTINGS_SECTIONS.find((item) => item.id === 'devices')!.title;
    expect(PHONE_ACCESS_PLACE).toBe(`Settings → ${section} → Phone access`); expect(OTHER_COMPUTERS_PLACE).toBe(`Settings → ${section} → Other computers`);
  });
});
