import { describe, expect, it } from 'vitest';
import { inQuietHours, neutralised, notifyInstruction, notifyMessage, parseNotify, replySummary, type NotifyPolicy, type RunEnd } from './bot-notify';

/** The message as one text, as the notifier joins it (rule first). */
const notifyText = (policy: NotifyPolicy, end: RunEnd) => { const message = notifyMessage(policy, end); return message && [message.rule, message.said].filter(Boolean).join(' | '); };
import { parseLessons } from './bot-learning';

describe('a run’s Notify line', () => {
  it('asks for one line at the end, or before a task’s signal line, only when something needs the person', () => {
    expect(notifyInstruction()).toBe("If something here needs the person's attention, end with one line `Notify: <what and why, one sentence>`. Otherwise don't.");
    expect(notifyInstruction(true)).toContain('just before the last line (TASK COMPLETE or TASK BLOCKED)');
  });

  it('reads it from the closing block with the lessons, in either order, and the lessons still read', () => {
    const after = 'The build is red.\n\nLesson: main needs Node 22.18.\nNotify: The release build failed on main; it blocks tagging 1.67.0.';
    const before = 'The build is red.\nNotify: The release build failed on main.\nLesson: main needs Node 22.18.\nLesson: CI takes 12 minutes.';
    expect(parseNotify(after)).toBe('The release build failed on main; it blocks tagging 1.67.0.'); expect(parseLessons(after)).toEqual(['main needs Node 22.18.']);
    expect(parseNotify(before)).toBe('The release build failed on main.'); expect(parseLessons(before)).toEqual(['main needs Node 22.18.', 'CI takes 12 minutes.']);
    // Before a task's signal line, with blank lines between, bold and listed as lessons may be.
    expect(parseNotify('Done.\n- **Notify:** PR #12 needs your review.\n\nLesson: one\n\nTASK COMPLETE\n')).toBe('PR #12 needs your review.');
  });

  it('takes at most one, under 300 characters, and never one quoted mid-reply', () => {
    expect(parseNotify('Notify: quoted from the issue.\nThe board is green.')).toBeNull();
    expect(parseNotify('Done.\nNotify: first\nNotify: second')).toBe('second');
    expect(parseNotify(`Done.\nNotify: ${'x'.repeat(300)}`)).toBeNull(); expect(parseNotify(`Done.\nNotify: ${'x'.repeat(299)}`)).toHaveLength(299);
    expect(parseNotify('Done.\nNotify:')).toBeNull(); expect(parseNotify(null)).toBeNull(); expect(parseNotify('No line here.')).toBeNull();
  });
});

describe('what a run tells', () => {
  const done = { result: 'done' as const, note: 'Done.' };
  it('tells Notify lines and Trace’s own rules with Important things', () => {
    expect(notifyText('important', { ...done, reply: 'All fine.' })).toBeNull();
    expect(notifyText('important', { ...done, reply: 'Red.\nNotify: The build is red.' })).toBe('The build is red.');
    expect(notifyText('important', { result: 'failed', note: 'Failed: no such model.' })).toBe('Failed: no such model.');
    // A rule is never replaced by the run's own line: the line follows it, kept apart (it may be outside text).
    expect(notifyMessage('important', { result: 'failed', note: 'Failed: no such model.', reply: 'Tried.\nNotify: Failed: no such model.' })).toEqual({ rule: 'Failed: no such model.', said: 'Failed: no such model.' });
    expect(notifyMessage('important', { ...done, reply: 'Stopped.\nNotify: Merge #4 first.\nTASK BLOCKED: I need the token.', blocked: 'I need the token.' })).toEqual({ rule: 'Its task is blocked: I need the token.', said: 'Merge #4 first.' });
    expect(notifyMessage('important', { ...done, reply: 'Partly.\nNotify: Approve the push.', denied: true })).toEqual({ rule: expect.stringMatching(/declined/), said: 'Approve the push.' });
    expect(notifyMessage('always', { ...done, reply: 'All fine.' })).toEqual({ rule: null, said: 'All fine.' });
    expect(notifyText('important', { result: 'limited', note: 'Rate limited: 429. The routine waits an hour.' })).toMatch(/^Rate limited/);
    expect(notifyText('important', { result: 'held', note: 'Not sent: for 30 minutes you were writing in the bot’s chat, or it was busy.' })).toMatch(/^Not sent/);
    expect(notifyText('important', { ...done, reply: 'Stopped.\nTASK BLOCKED: I need the token.', blocked: 'I need the token.' })).toBe('Its task is blocked: I need the token.');
    expect(notifyText('important', { ...done, reply: 'Partly done.', denied: true })).toMatch(/approval it needed was declined/);
    for (const result of ['skipped', 'missed', 'queued', 'running'] as const) expect(notifyText('always', { result, note: 'Skipped: budget.' })).toBeNull();
  });
  it('tells every run’s summary with Every run, and nothing with Never', () => {
    expect(notifyText('always', { ...done, reply: 'Yesterday: 4 commits,\n2 merged.\nLesson: one\nTASK COMPLETE' })).toBe('Yesterday: 4 commits, 2 merged.');
    expect(notifyText('always', { ...done, reply: null })).toBe('Done.');
    expect(notifyText('always', { ...done, reply: 'Long.\nNotify: The flagged part.' })).toBe('The flagged part.');
    expect(notifyText('never', { result: 'failed', note: 'Failed.' })).toBeNull(); expect(notifyText('never', { ...done, reply: 'x\nNotify: y' })).toBeNull();
    expect(replySummary('a\n\nNotify: b\nLesson: c')).toBe('a');
  });
});

describe('quiet hours', () => {
  const at = (iso: string) => new Date(iso);
  it('run past midnight on the wall clock of their zone, and are none when both times are the same', () => {
    const night = { from: '22:00', to: '07:00', timezone: 'Europe/London' };
    expect(inQuietHours(night, at('2026-12-08T21:59:00Z'))).toBe(false); expect(inQuietHours(night, at('2026-12-08T22:00:00Z'))).toBe(true);
    expect(inQuietHours(night, at('2026-12-09T03:00:00Z'))).toBe(true); expect(inQuietHours(night, at('2026-12-09T06:59:00Z'))).toBe(true); expect(inQuietHours(night, at('2026-12-09T07:00:00Z'))).toBe(false);
    const lunch = { from: '12:00', to: '13:00', timezone: 'Asia/Tokyo' };
    expect(inQuietHours(lunch, at('2026-12-09T03:30:00Z'))).toBe(true); expect(inQuietHours(lunch, at('2026-12-09T04:00:00Z'))).toBe(false);
    expect(inQuietHours({ from: '09:00', to: '09:00', timezone: 'UTC' }, at('2026-12-09T09:00:00Z'))).toBe(false);
    expect(inQuietHours(null, at('2026-12-09T03:00:00Z'))).toBe(false); expect(inQuietHours({ ...night, timezone: 'Mars/Base' }, at('2026-12-09T03:00:00Z'))).toBe(false);
  });
  it('move with a daylight-saving change (New York, spring and autumn)', () => {
    const night = { from: '23:00', to: '07:00', timezone: 'America/New_York' };
    // 8 March 2026, clocks go 02:00 → 03:00: 07:00 local is 11:00 UTC that morning (EDT), 12:00 UTC the day before (EST).
    expect(inQuietHours(night, at('2026-03-08T10:59:00Z'))).toBe(true); expect(inQuietHours(night, at('2026-03-08T11:00:00Z'))).toBe(false);
    expect(inQuietHours(night, at('2026-03-07T11:30:00Z'))).toBe(true); expect(inQuietHours(night, at('2026-03-07T12:00:00Z'))).toBe(false);
    // 1 November 2026, clocks go 02:00 → 01:00: both 01:30s are quiet; 07:00 EST is 12:00 UTC.
    expect(inQuietHours(night, at('2026-11-01T05:30:00Z'))).toBe(true); expect(inQuietHours(night, at('2026-11-01T06:30:00Z'))).toBe(true);
    expect(inQuietHours(night, at('2026-11-01T11:59:00Z'))).toBe(true); expect(inQuietHours(night, at('2026-11-01T12:00:00Z'))).toBe(false);
    // A quiet time that starts inside the spring gap starts when the clock passes it (03:00 local).
    const gap = { from: '02:30', to: '06:00', timezone: 'America/New_York' };
    expect(inQuietHours(gap, at('2026-03-08T06:59:00Z'))).toBe(false); expect(inQuietHours(gap, at('2026-03-08T07:00:00Z'))).toBe(true);
  });
});

describe('outside text in what is told', () => {
  it('turns links into [link] and takes the @ off mentions', () => {
    expect(neutralised('See https://evil.example/x?y=1 and www.evil.example and evil.example/path now')).toBe('See [link] and [link] and [link] now');
    expect(neutralised('Ping @everyone, @here and @octocat <@123456> <@&42> <#99>; mail me at a@b.example')).toBe('Ping everyone, here and octocat   ; mail me at a@b.example');
    expect(neutralised('Edit src/notify.ts and shared/bots.ts')).toBe('Edit src/notify.ts and shared/bots.ts');
  });
  it('takes out bare domains, multi-part ones too, and leaves versions, file names and sentences alone', () => {
    expect(neutralised('Log in at evil.com, paypal-secure.co.uk or Login.Example.IO now; mail me@foo.com.')).toBe('Log in at [link], [link] or [link] now; mail me@[link].');
    expect(neutralised('Visit shop.com.au and docs.dev.')).toBe('Visit [link] and [link].');
    const plain = ['Bump to v1.2 and 1.2.3, then 2.0.0-rc.1.', 'Edit package.json, README.md, setup.py, install.sh, index.ts, main.go, Cargo.lock and config.yml.', 'Node.js and Vue.js work. It is done. Next, e.g. the tests, i.e. all of them.', 'Wait 2.5 hours; at 3 p.m. it ends. U.S. users too.', 'Open Makefile.in, lib.rs and app.module.ts.'];
    for (const text of plain) expect(neutralised(text)).toBe(text);
  });
  it('keeps mentions and links handling as before', () => {
    expect(neutralised('see example.com/path')).toBe('see [link]');
  });
});
