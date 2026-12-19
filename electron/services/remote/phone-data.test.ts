import { describe, expect, it } from 'vitest';
import { channelFactsMemo, lastSegment, phoneTaskFields, remoteChannelFacts, remoteTasks, remoteUsage, remoteUsagePeriod, USAGE_ROWS } from './phone-data';
import type { UsageRecord } from '../../../shared/hub';
import type { Task } from '../../../shared/workbench';

describe('phone data', () => {
  it('names a folder by its last part only, on Windows and elsewhere', () => {
    expect(lastSegment('C:\\Users\\me\\work\\app')).toBe('app'); expect(lastSegment('C:\\Users\\me\\work\\app\\')).toBe('app');
    expect(lastSegment('/home/me/app/')).toBe('app'); expect(lastSegment('\\\\server\\share\\app')).toBe('app');
    expect(lastSegment(null)).toBe(''); expect(lastSegment('')).toBe('');
  });
  it('gives no budget unless one is set, and the default warning share otherwise', () => {
    const today = { day: '2026-11-07', claude: 1, codex: 2, cost: null, complete: false };
    expect(remoteUsage(today, [], null).budget).toBeNull();
    expect(remoteUsage(today, [], { dailyTokens: null, dailyCost: null }).budget).toBeNull();
    expect(remoteUsage(today, [], { dailyCost: 5 }).budget).toEqual({ tokens: null, dollars: 5, warnAt: 0.8 });
  });
});

describe('what phones see of tasks, channels and longer usage', () => {
  const record = (more: Partial<UsageRecord>): UsageRecord => ({ runId: 'r', sessionId: 's1', engine: 'claude', model: 'claude-opus-5-5', cwd: 'C:\\Users\\me\\app', timestamp: new Date(2026, 10, 10, 9).toISOString(), input: 100, output: 50, cached: 10, cacheWrite: 0, reasoning: null, context: null, cost: 1, ...more });
  const task = (more: Partial<Task> = {}): Task => ({ id: 't1', title: 'Fix', directory: 'C:\\Users\\me\\app', sessionId: 's1', scope: ['**'], status: 'active', notes: '', verificationId: null, createdAt: '2026-11-01T00:00:00.000Z', ...more });
  it('shows a task\'s details, notes, what a blocked agent needs and its pull request, and the whole folder only when asked', () => {
    const [shown] = remoteTasks([task({ details: 'Do it', notes: 'n', outcome: 'blocked', outcomeNote: 'Which file?', pullRequest: 'https://github.com/o/r/pull/1' })], ['s1']);
    expect(shown).toMatchObject({ details: 'Do it', notes: 'n', blocked: 'Which file?', pullRequest: 'https://github.com/o/r/pull/1', folder: 'app', channel: 1 }); expect(shown).not.toHaveProperty('directory');
    expect(remoteTasks([task()], ['s1'], true)[0]).toMatchObject({ directory: 'C:\\Users\\me\\app' });
    // A stopped task's note is not "what it needs": only a blocked one's.
    expect(remoteTasks([task({ outcome: 'stopped', outcomeNote: 'x' })], [])[0]).not.toHaveProperty('blocked');
  });
  it('makes a new task To do with the whole project, and keeps an edited one\'s status, files and check unless its folder changed', () => {
    expect(phoneTaskFields({ title: ' New ', details: ' d ', directory: '/a', sessionId: null }, undefined)).toEqual({ title: 'New', details: 'd', directory: '/a', sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null });
    const old = task({ scope: ['src/**'], status: 'review', notes: 'old', verificationId: '0f8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d' });
    expect(phoneTaskFields({ id: 't1', title: 'Fix', directory: old.directory, sessionId: 's1' }, old)).toMatchObject({ id: 't1', scope: ['src/**'], status: 'review', notes: 'old', verificationId: old.verificationId });
    expect(phoneTaskFields({ id: 't1', title: 'Fix', notes: '', directory: '/elsewhere', sessionId: 's1' }, old)).toMatchObject({ notes: '', verificationId: null, status: 'review' });
    expect(phoneTaskFields({ id: 't1', title: 'Fix', directory: old.directory, sessionId: 's1' }, old)).not.toHaveProperty('details');
  });
  it('gives each channel its run\'s model and context, and its tokens and cost today over all its runs', () => {
    const now = new Date(2026, 10, 10, 15);
    const records = [record({ runId: 'r1', context: { used: 45000, limit: 0 } }), record({ runId: 'r0', timestamp: new Date(2026, 10, 10, 8).toISOString(), model: 'old', input: 10, output: 5, cached: 0, cost: 0.5 }), record({ runId: 'r9', sessionId: 's2', timestamp: new Date(2026, 10, 1).toISOString(), engine: 'codex', model: 'gpt-6', context: { used: 10, limit: 100 } })];
    const facts = remoteChannelFacts(records, [{ id: 's1', runId: 'r1' }, { id: 's2', runId: 'r9' }, { id: 's3', runId: null }], now);
    expect(facts.s1).toEqual({ model: 'claude-opus-5-5', context: { used: 45000, limit: 0 }, tokens: 165, cost: 1.5 });
    // An earlier day's session is not today's tokens; a channel with no run has no model; a window is passed on only as the CLI reported it.
    expect(facts.s2).toEqual({ model: 'gpt-6', context: { used: 10, limit: 100 }, tokens: 0, cost: null }); expect(facts.s3).toEqual({ tokens: 0, cost: null });
  });
  it('does not read every usage record again for a repeated question: the same records, channels and day give the same answer', () => {
    const now = new Date(2026, 10, 10, 15); const records = [record({ runId: 'r1' })]; const channels = [{ id: 's1', runId: 'r1' }]; const facts = channelFactsMemo();
    const first = facts(records, channels, now); expect(facts(records, [...channels], now)).toBe(first);
    expect(facts([...records], channels, now)).not.toBe(first); expect(facts(records, [{ id: 's1', runId: null }], now)).not.toBe(first); expect(facts(records, channels, new Date(2026, 10, 11, 1))).not.toBe(first);
  });
  it('totals the sessions that started in a window, lists the newest 100 and counts the rest, and leaves other computers\' out', () => {
    const now = new Date(2026, 10, 10, 15);
    const inside = Array.from({ length: 103 }, (_, index) => record({ runId: `r${index}`, timestamp: new Date(2026, 10, 10, 14, 59 - Math.floor(index / 2), index % 60).toISOString(), engine: index === 0 ? 'codex' : 'claude', context: index === 1 ? { used: 90, limit: 100 } : null }));
    const records = [...inside, record({ runId: 'old', timestamp: new Date(2026, 10, 2).toISOString() }), record({ runId: 'far', machine: 'Laptop' }), record({ runId: 'agent', engine: 'custom', input: 9999 })];
    const period = remoteUsagePeriod(records, 7, (sessionId) => sessionId === 's1' ? 3 : null, now);
    expect(period.sessions).toBe(104); expect(period.rows).toHaveLength(USAGE_ROWS); expect(period.more).toBe(4); expect(period.overContext).toBe(1);
    expect(period.tokens.codex).toBe(140); expect(period.tokens.claude).toBe(102 * 150); expect(period.rows.every((row, index, all) => index === 0 || all[index - 1].at >= row.at)).toBe(true);
    expect(period.rows[0]).toMatchObject({ channel: 3, folder: 'app' }); expect(JSON.stringify(period)).not.toMatch(/Users/);
    // Nearly the start of a 7-day window counts; a day before it does not.
    expect(remoteUsagePeriod([record({ timestamp: new Date(2026, 10, 4, 0, 1).toISOString() })], 7, () => null, now).sessions).toBe(1); expect(remoteUsagePeriod([record({ timestamp: new Date(2026, 10, 3, 23, 59).toISOString() })], 7, () => null, now).sessions).toBe(0);
  });
});
