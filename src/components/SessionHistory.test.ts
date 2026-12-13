import { describe, expect, it } from 'vitest';
import { runBadge, runMatches, runTitle } from './SessionHistory';
import { createSession } from '../state/workspace-store';
import type { SessionHistoryRun } from '../../shared/types';

describe('a recorded run\'s badge', () => {
  it('calls an active run Running now, in its engine\'s colour, as a channel is', () => {
    expect(runBadge({ status: 'running', exitCode: null, engine: 'claude' })).toEqual({ word: 'Running now', tone: 'claude' });
    expect(runBadge({ status: 'running', exitCode: null, engine: 'codex' })).toEqual({ word: 'Running now', tone: 'codex' });
  });
  it('calls a clean run Completed and a failed one by its exit code, in the list and the record alike', () => {
    expect(runBadge({ status: 'completed', exitCode: 0, engine: 'claude' })).toEqual({ word: 'Completed', tone: 'success' });
    expect(runBadge({ status: 'completed', exitCode: 1, engine: 'claude' })).toEqual({ word: 'Exit 1', tone: 'danger' });
    expect(runBadge({ status: 'completed', exitCode: -1, engine: 'codex' })).toEqual({ word: 'Exit -1', tone: 'danger' });
  });
  it('keeps an interrupted run in the limit colour', () => {
    expect(runBadge({ status: 'interrupted', exitCode: null, engine: 'codex' })).toEqual({ word: 'Interrupted', tone: 'limit' });
  });
});

describe('a recorded run in the list', () => {
  const channel = { ...createSession('codex', { mode: 'independent', cwd: 'C:\\Projects\\shop' }), title: 'Checkout fix' };
  const run = (sessionId: string, cwd: string): SessionHistoryRun => ({ runId: 'r-' + sessionId, sessionId, engine: 'codex', config: { engine: 'codex', model: 'gpt-5', reasoningEffort: null }, cwd, startedAt: '2026-12-12T10:00:00Z', endedAt: null, status: 'completed', exitCode: 0, recordedBytes: 10, logTruncated: false } as SessionHistoryRun);
  it('leads with its channel while the channel is open, else its engine, and always its project folder', () => {
    expect(runTitle(run(channel.id, 'C:\\Projects\\shop'), [channel])).toEqual({ title: 'CH1 · Checkout fix', folder: 'shop' });
    expect(runTitle(run('gone', 'C:\\Projects\\blog'), [channel])).toEqual({ title: 'Codex', folder: 'blog' });
  });
  it('filters by channel, folder, engine or model', () => {
    expect(runMatches(run(channel.id, 'C:\\Projects\\shop'), [channel], 'checkout')).toBe(true);
    expect(runMatches(run('gone', 'C:\\Projects\\blog'), [channel], 'BLOG')).toBe(true);
    expect(runMatches(run('gone', 'C:\\Projects\\blog'), [channel], 'gpt-5')).toBe(true);
    expect(runMatches(run('gone', 'C:\\Projects\\blog'), [channel], 'shop')).toBe(false);
    expect(runMatches(run('gone', 'C:\\Projects\\blog'), [channel], '  ')).toBe(true);
  });
});
