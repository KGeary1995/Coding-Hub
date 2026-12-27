// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SystemHealth } from '../../../shared/system-health';
import type { UsageRecord } from '../../../shared/hub';
import type { Session } from '../../../shared/types';

const host = vi.hoisted(() => ({ stopSession: vi.fn(async (_id: string) => true) })); const bench = vi.hoisted(() => ({ workbench: vi.fn() }));
vi.mock('../../runtime/use-native-host', () => host); vi.mock('../../runtime/workbench', () => bench);
import { useHubStore } from '../../state/hub-store';
import { usePageNotices } from '../../state/page-notice';
import { healthRows, healthVerdict, idleRows, otherMemory, size, useHealthLevel } from '../../state/system-health';
import { useWorkspaceStore } from '../../state/workspace-store';
import { HealthScreen } from './HealthScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.now(); const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const session = (id: string, engine: string, patch: Partial<Session> = {}): Session => ({ id, title: `Job of ${id}`, config: { engine, model: '', ...(engine === 'shell' ? {} : { chat: true }), ...(engine === 'custom' ? { agentId: 'mine' } : {}) } as Session['config'], binding: { mode: 'workspace' }, status: 'running', pid: 1, runId: `run-${id}`, error: null, attention: null, createdAt: '', endedAt: null, exitCode: null, logFile: null, ...patch } as Session);
const AGENTS = ['claude', 'codex', 'gemini', 'custom'] as const; const all = [...AGENTS.map((engine) => session(engine, engine)), session('shell', 'shell')];
const usage = (minutes: number) => all.map((item) => ({ runId: item.runId, lastReply: ago(minutes) }) as UsageRecord);
const health = (patch: Partial<SystemHealth> = {}): SystemHealth => ({ platform: 'mac', at: NOW, level: 'fine', cores: 10, memory: { used: 9216, total: 16384, swap: 0 }, cpu: 26, graphics: { name: 'Apple M5', percent: 18, used: 922, total: null, shared: true, celsius: null }, slowedByHeat: false, disk: { free: 192_512, total: 505_856 },
  uses: [...all.map((item, index) => ({ id: item.id, kind: 'channel' as const, name: '', engine: item.config.engine, sessionId: item.id, memory: 1000 - index * 100, cpu: 1 })), { id: 'trace', kind: 'trace', name: 'Trace itself', memory: 700, cpu: 2 }],
  points: [{ at: NOW - 4000, memory: 9000, cpu: 20, gpu: 10, vram: 900 }, { at: NOW, memory: 9216, cpu: 26, gpu: 18, vram: 922 }], freezes: [], ...patch });

describe('what the page says', () => {
  it('writes sizes as people read them', () => { expect([size(410), size(999), size(1945), size(16384), size(192_512), size(2_000_000)]).toEqual(['410 MB', '999 MB', '1.9 GB', '16 GB', '188 GB', '1,953 GB']); });
  it('offers to stop an idle agent of every kind when memory is short, never one at work, a plain terminal or a Round Table', () => {
    const rows = healthRows(health(), all, usage(40), NOW); expect(idleRows(rows).map((row) => row.engine)).toEqual([...AGENTS]); expect(idleRows(healthRows(health(), all, usage(4), NOW))).toEqual([]);
    const busy = all.map((item) => ({ ...item, attention: 'approval' }) as unknown as Session); expect(idleRows(healthRows(health(), busy, usage(40), NOW))).toEqual([]);
    const verdict = healthVerdict(health({ level: 'low' }), idleRows(rows)); expect(verdict.title).toBe('This Mac is short of memory'); expect(verdict.text).toContain('Stopping the 4 idle channels frees up to 3.3 GB. Their chats stay');
    expect(healthVerdict(health({ level: 'low' }), []).text).toContain('Close apps you do not need');
  });
  it('counts a Round Table’s seats in its lead’s line and never offers to stop it', () => {
    const lead = session('claude', 'claude', { roundTable: { partner: 'codex' } as unknown as Session['roundTable'] }); const rows = healthRows(health(), [lead, session('codex', 'codex')], usage(40), NOW);
    expect(rows.find((row) => row.id === 'claude')).toMatchObject({ memory: 1900, cpu: 2 }); expect(rows.some((row) => row.id === 'codex')).toBe(false); expect(idleRows(rows).some((row) => row.id === 'claude')).toBe(false);
  });
  it('names what else is wrong: a full card, little disk space, heat', () => {
    const verdict = healthVerdict(health({ platform: 'windows', graphics: { name: 'Card', percent: 99, used: 11_900, total: 12_282, shared: false, celsius: 80 }, disk: { free: 5000, total: 900_000 }, slowedByHeat: true }), []);
    expect(verdict).toMatchObject({ level: 'busy', title: 'This PC needs a look' }); expect(verdict.text).toMatch(/Graphics memory is nearly full.*4\.9 GB of disk space.*hot/);
    expect(healthVerdict(health(), [])).toEqual({ level: 'fine', title: 'This Mac has memory to spare', text: '7 GB of memory is free.' });
  });
  it('never counts other apps below zero, and says nothing where memory is not known', () => { expect(otherMemory(health({ memory: { used: 1000, total: 16384, swap: null } }))).toBe(0); expect(otherMemory(health({ memory: { used: null, total: 16384, swap: null } }))).toBeNull(); });
});

describe('the page', () => {
  let root: Root; let page: HTMLElement; let now: SystemHealth;
  const open = async () => { await act(async () => { root.render(<HealthScreen />); }); };
  const button = (name: string) => [...page.querySelectorAll('button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent) === name)!;
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); vi.clearAllMocks(); now = health(); bench.workbench.mockImplementation(async () => now); useWorkspaceStore.setState({ sessions: all, rootDirectory: '/site' }); useHubStore.setState({ usage: usage(40) }); useHealthLevel.setState({ level: 'fine' }); usePageNotices.setState({ items: [] }); page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
  afterEach(() => { act(() => root.unmount()); page.remove(); vi.useRealTimers(); });

  it('shows the four readings and a line for each kind of agent, and reads again every two seconds until it is left', async () => {
    await open(); expect([...page.querySelectorAll('.tr-health-card')].map((card) => `${card.querySelector('h3')!.textContent} ${card.querySelector('strong')!.textContent}`)).toEqual(['Memory (RAM) 9 GB', 'Graphics memory (VRAM) 922 MB', 'Processor 26%', 'Graphics 18%']);
    expect([...page.querySelectorAll('[data-use]')].map((line) => line.getAttribute('data-use'))).toEqual(['claude', 'codex', 'gemini', 'custom', 'trace', 'shell', 'other']); expect(page.textContent).toContain('a Mac has no separate graphics memory');
    now = health({ cpu: 71 }); await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); expect(page.textContent).toContain('71%'); const calls = bench.workbench.mock.calls.length;
    act(() => root.render(null)); await vi.advanceTimersByTimeAsync(10_000); expect(bench.workbench).toHaveBeenCalledTimes(calls);
  });
  it('asks for the range chosen, and draws no line over the time the computer slept', async () => {
    now = health({ points: [-3_000_000, -2_970_000, -60_000, -30_000].map((at) => ({ at: NOW + at, memory: 9000, cpu: 5, gpu: null, vram: null })) }); await open(); await act(async () => { button('1 hour').click(); }); expect(bench.workbench).toHaveBeenLastCalledWith({ action: 'system-health', range: 'hour' });
    const cards = page.querySelectorAll('.tr-health-card'); expect(cards[0].querySelectorAll('polyline')).toHaveLength(2); expect(cards[1].querySelectorAll('polyline')).toHaveLength(0);
  });
  it.each([...AGENTS, 'shell'] as const)('stops one channel of %s', async (engine) => { await open(); await act(async () => { button(`Stop Job of ${engine}`).click(); }); expect(host.stopSession.mock.calls).toEqual([[engine]]); expect(usePageNotices.getState().items[0].text).toBe(`“Job of ${engine}” stopped. Its chat stays.`); });
  it('stops the idle ones together when memory is short, and says which stayed', async () => {
    now = health({ level: 'low' }); host.stopSession.mockImplementation(async (id: string) => id !== 'codex'); await open(); expect(useHealthLevel.getState().level).toBe('low'); await act(async () => { button('Stop these 4').click(); });
    expect(host.stopSession.mock.calls.map(([id]) => id)).toEqual([...AGENTS]); expect(usePageNotices.getState().items[0].text).toBe('“Job of codex” could not be stopped.'); host.stopSession.mockImplementation(async () => true);
  });
  it('says so when it cannot measure, and when programs cannot be listed', async () => {
    bench.workbench.mockRejectedValueOnce(new Error('Wait for Trace to finish starting.')); await open(); expect(page.querySelector('[role="alert"]')!.textContent).toContain('Wait for Trace');
    now = health({ uses: [], graphics: null }); await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); expect(page.querySelector('[role="alert"]')).toBeNull(); expect(page.textContent).toContain('Programs could not be listed'); expect(page.textContent).toContain('This computer does not report it');
  });
});
