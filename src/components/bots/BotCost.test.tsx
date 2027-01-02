// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotRun, BotView } from '../../../shared/bots';
import { useBotStore } from '../../state/bot-store';
import { costWords, RunsList, usageWords } from '../BotsPanel';
import { useBotCost } from './BotsPage';

const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222';
const run = (change: Partial<BotRun> = {}): BotRun => ({ id: 'r1', botId: A, routineId: 'x', trigger: 'Schedule', at: '2026-12-09T09:00:00Z', result: 'done', note: 'Answered in its chat.', where: 'chat', ...change });

describe('what a bot’s work cost, in words', () => {
  it('says today and the last 7 days as an estimate, and never $0.00', () => {
    expect(costWords({ today: 1.239, week: 1208.9, unpriced: false })).toBe('Estimated cost: $1.24 today, $1,208.90 in the last 7 days, its chat included.');
    expect(costWords({ today: 0, week: 0.004, unpriced: true })).toBe('Estimated cost: nothing today, less than $0.01 in the last 7 days, its chat included. Work with no known price is left out.');
    expect(costWords({ today: 0, week: 0, unpriced: true })).toBe('Estimated cost: not known, as its work has no known price.'); expect(costWords({ today: 0, week: 0, unpriced: false })).toBe('No use in the last 7 days.');
  });
  it('says a run’s tokens, its cost where known, a task’s as its whole channel’s and one going as so far', () => {
    expect(usageWords(run({ usage: { input: 1200, output: 34, costUsd: 0.0124 } }))).toBe('1,234 tokens, $0.012'); expect(usageWords(run({ usage: { input: 1, output: 1, costUsd: 0.0004 } }))).toBe('2 tokens, under $0.001');
    expect(usageWords(run({ usage: { input: 1, output: 1 } }))).toBe('2 tokens'); expect(usageWords(run())).toBe('');
    expect(usageWords(run({ where: 'task', usage: { input: 1, output: 1, costUsd: 1 } }))).toBe('2 tokens, $1.000 (its whole channel)'); expect(usageWords(run({ result: 'running', usage: { input: 1, output: 1 } }))).toBe('2 tokens so far');
  });
  it('is one line over the runs, and none while it is not known', () => {
    const bot = { id: A, name: 'Ops', avatar: { kind: 'initial', color: '#4f8cff' }, routines: [], paused: false } as unknown as BotView; const list = (cost?: { today: number; week: number; unpriced: boolean }) => renderToStaticMarkup(<RunsList bot={bot} runs={[run({ usage: { input: 1, output: 1 } })]} cost={cost} busy={false} pausedAll={false} onClose={() => {}} onRunAgain={() => {}} onOpenChat={() => {}} />);
    expect(list({ today: 1, week: 2, unpriced: false })).toContain('Estimated cost: $1.00 today'); expect(list()).not.toContain('cost'); expect(list(), 'a line of its own, as a long one is cut at its end').toContain('<small>2 tokens</small>');
  });
});

describe('the Runs sheet’s cost', () => {
  let host: HTMLElement; let root: ReturnType<typeof createRoot>; let asked: string[]; let answer: (botId: string) => unknown;
  function Line({ bot, runs }: { bot: string | null; runs?: BotRun[] }) { const cost = useBotCost(bot, runs); return <p>{cost ? cost.week : 'none'}</p>; }
  const draw = (bot: string | null, runs?: BotRun[]) => act(async () => { root.render(<Line bot={bot} runs={runs} />); });
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; vi.useFakeTimers({ now: new Date('2026-12-09T10:00:00Z') }); useBotStore.setState(useBotStore.getInitialState(), true); asked = []; answer = (id) => ({ ok: true, value: { today: 0, week: id === A ? 1 : 2, unpriced: false } });
    (window as unknown as { codingHub: unknown }).codingHub = { workbench: async (request: { action: string; botId: string }) => { asked.push(request.action); return request.action === 'bot-cost' ? answer(request.botId) : { ok: true, value: [] }; } }; host = document.createElement('div'); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); delete (window as unknown as { codingHub?: unknown }).codingHub; });

  it('is read with the runs and again each time they are, and another bot’s is never shown', async () => {
    await draw(null); expect(asked).toEqual([]); const runs = [run()]; await draw(A, runs); expect(host.textContent).toBe('1'); await draw(A, runs); expect(asked).toHaveLength(1); await draw(A, [...runs]); expect(asked).toHaveLength(2);
    answer = () => new Promise(() => {}); await draw(B, [run({ botId: B })]); expect(host.textContent).toBe('none');
  });
  it('that cannot be read is no line and no error', async () => { answer = () => ({ ok: false, error: { code: 'X', message: 'No.' } }); await draw(A, [run()]); expect(host.textContent).toBe('none'); expect(useBotStore.getState().error).toBe(''); });
  it('reads the runs once more when one has just ended, as its last lines come after', async () => {
    await draw(A, [run({ endedAt: '2026-12-09T09:59:59.500Z' })]); await act(async () => { await vi.advanceTimersByTimeAsync(2900); }); expect(asked).toEqual(['bot-cost']); await act(async () => { await vi.advanceTimersByTimeAsync(200); }); expect(asked).toEqual(['bot-cost', 'bot-runs']);
    asked.length = 0; await draw(A, [run({ endedAt: '2026-12-09T09:59:59.500Z' })]); await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(asked).toEqual(['bot-cost']);
  });
});
