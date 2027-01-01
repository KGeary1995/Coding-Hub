import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedBot, LinkedComputer, RemoteMemory, RemoteTask, RemoteUsage } from '../../../shared/remote';
import type { PhoneSettings } from '../../../shared/phone-settings';

vi.mock('../../runtime/workbench', () => ({ workbench: vi.fn(() => new Promise(() => {})) }));
const { UsageView } = await import('./LinkedUsage');
const { TasksView, MOVES } = await import('./LinkedTasks');
const { MemoryView } = await import('./LinkedMemory');
const { PrefsView } = await import('./LinkedComputerSettings');
const { LinkedBotOverview, LinkedBotChat, LinkedBotPane, LinkedBotSkills } = await import('./LinkedBots');
const { LinkedPreviewPanel } = await import('./LinkedComputerView');
const { LinkedPanel } = await import('./LinkedPanel');
const { asksFullAccess } = await import('./LinkedSettings');

const computer: LinkedComputer = { id: 'c1', name: 'MacBook', url: null, linked: true, connected: true, error: null, channels: [] };
const usage: RemoteUsage = { day: '2026-12-19', tokens: { claude: 1500, codex: 500 }, cost: 1.5, complete: true, others: [{ machine: 'Desk', tokens: 2000, cost: null }],
  limits: [{ engine: 'claude', account: 'Default', windows: [{ label: 'Session', usedPercent: 42, resets: null }], plan: 'Max', checkedAt: '2026-12-19T09:00:00.000Z', error: null }, { engine: 'codex', account: 'Default', windows: [], plan: null, checkedAt: '2026-12-19T09:00:00.000Z', error: 'Codex could not be started', failed: true }],
  budget: { tokens: 8000, dollars: null, warnAt: 0.8 } };

describe('another computer’s views on its tab', () => {
  it('draws its usage as the phone does: today, by computer and agent, the budget, and each plan’s limits with a failed check said', () => {
    const html = renderToStaticMarkup(<UsageView computer={computer} usage={usage} />);
    expect(html).toContain('<strong>4k</strong> tokens'); expect(html).toContain('$1.50'); expect(html).toContain('By computer: MacBook 2k, Desk 2k'); expect(html).toContain('MacBook by agent: Claude 2k, Codex 500');
    expect(html).toContain('Daily budget of 8k tokens'); expect(html).toContain('>50%<'); expect(html).toContain('role="meter"'); expect(html).toContain('Session: <strong>42%</strong>');
    expect(html).toContain('Codex could not be started. Refresh to try again, or check the agent on that computer.');
    expect(renderToStaticMarkup(<UsageView computer={computer} usage={{ ...usage, limits: [], budget: null }} />)).toContain('None yet. They show once an agent on MacBook reports them.');
  });
  it('lists its tasks by column with the moves its phones offer, and text as text', () => {
    const task = (fields: Partial<RemoteTask>): RemoteTask => ({ id: 't1', title: 'Fix <b>the</b> build', status: 'review', sessionId: 's', channel: 2, files: ['src/**'], updatedAt: '2026-12-19T08:00:00.000Z', ...fields });
    const html = renderToStaticMarkup(<TasksView computer={computer} busy={false} move={() => {}} tasks={[task({}), task({ id: 't2', status: 'todo', title: 'Next' }), task({ id: 't3', status: 'working', outcome: 'failed' }), task({ id: 't4', status: 'done' })]} />);
    expect(html).toContain('Ready for review'); expect(html).toContain('Fix &lt;b&gt;the&lt;/b&gt; build'); expect(html).toContain('aria-label="Mark done: Fix &lt;b&gt;the&lt;/b&gt; build"'); expect(html).toContain('aria-label="Start working: Next"'); expect(html).toContain('channel failed');
    expect(html.match(/Mark done:|Start working:/g)).toHaveLength(2); expect(MOVES.done).toBeUndefined(); expect(MOVES.working).toBeUndefined();
    expect(renderToStaticMarkup(<TasksView computer={computer} busy={false} move={() => {}} tasks={[]} />)).toContain('No tasks on MacBook');
  });
  it('shows its projects’ notes as text and a handoff box; with no projects, says so', () => {
    const projects: RemoteMemory[] = [{ project: 'p1', name: 'app', notes: [{ id: 'n1', title: 'Hand <i>over</i>', author: 'claude', createdAt: '2026-12-19T08:00:00.000Z', content: 'Read the diff.' }] }];
    const html = renderToStaticMarkup(<MemoryView computer={computer} projects={projects} reload={() => {}} />);
    expect(html).toContain('Hand &lt;i&gt;over&lt;/i&gt;'); expect(html).toContain('Read the diff.'); expect(html).toContain('Leave a handoff'); expect(html).toContain('Save handoff');
    expect(renderToStaticMarkup(<MemoryView computer={computer} projects={[]} reload={() => {}} />)).toContain('No projects on MacBook yet');
  });
  it('lists the everyday settings by their sections, bots’ quiet hours included, and says where everything else is changed', () => {
    const values: PhoneSettings = { useClaude: true, useCodex: true, useGemini: false, updateAgents: true, safeActions: true, suggestReplies: true, suggestRepliesOthers: false, taskTools: true, channelTools: true, automaticMemory: true, autoApplyRules: false, taskPullRequests: false, watchPullRequests: true, autoCleanup: true, autoChecks: true, alerts: true, quietHours: { from: '22:00', to: '07:00' }, dailyTokens: 5000, dailyCost: null, limitWarning: null };
    const html = renderToStaticMarkup(<PrefsView computer={computer} values={values} save={() => {}} refuse={() => {}} />);
    expect(html.match(/role="switch"/g)).toHaveLength(17); expect(html).toContain('value="22:00"'); expect(html).toContain('value="5000"'); expect(html).toContain('Daily token budget'); expect(html).toContain('Everything else in Settings is changed on MacBook');
    expect(html).not.toContain('Drive'); expect(renderToStaticMarkup(<PrefsView computer={{ ...computer, connected: false }} values={values} save={() => {}} refuse={() => {}} />)).toContain('disabled=""');
  });
  const more = { agent: 'Claude Code', state: 'idle' as const, lastRun: { at: '2026-12-19T08:00:00.000Z', result: 'failed', note: '' }, nextAt: null, paused: false };
  const bot = (fields: Partial<LinkedBot>): LinkedBot => ({ ...more, id: 'b1', name: 'Scout', title: 'Lead', routines: [{ id: 'r1', name: 'Morning', trigger: 'Every day', paused: false }], ...fields });
  it('draws a bot with its runs, Run now, its chat and Pause, a lesson that waits and what it learned', () => {
    const html = renderToStaticMarkup(<LinkedBotOverview bot={bot({ waiting: [{ kind: 'lesson', id: 'l1', routine: 'Morning', at: '2026-12-19T08:00:00.000Z', text: 'Keep <it> short' }, { kind: 'skill', id: 'r1', routine: 'Morning', at: '2026-12-19T08:00:00.000Z' }], learned: [{ kind: 'lesson', status: 'saved', routine: 'Morning', at: '2026-12-19T08:00:00.000Z', text: 'Be brief' }] })} pausedAll={false} connected act={() => {}} openSkills={() => {}} />);
    expect(html).toContain('Last run'); expect(html).toContain('Failed'); expect(html).toContain('aria-label="Run Morning now"');
    expect(html).toContain('Keep &lt;it&gt; short'); expect(html).toContain('aria-label="Approve Scout’s lesson from Morning"'); expect(html.match(/>Dismiss</g)).toHaveLength(2); expect(html).toContain('Its text is in Scout’s Skills.'); expect(html).toContain('aria-label="Read Scout’s skill from Morning"'); expect(html).toContain('What Scout learned: 1 lesson, learned ');
    const off = renderToStaticMarkup(<LinkedBotOverview bot={bot({ state: 'paused', paused: true, chat: false })} pausedAll={false} connected act={() => {}} openSkills={() => {}} />);
    expect(off).toContain('Paused: it runs nothing'); expect(off).toMatch(/aria-label="Run Morning now"[^>]*disabled|disabled=""[^>]*aria-label="Run Morning now"/);
  });
  it('draws a bot’s pane with its three parts, its chat first unless something waits or it has none, and Pause or Resume', () => {
    const pane = (fields: Partial<LinkedBot>) => renderToStaticMarkup(<LinkedBotPane computer={computer} bot={bot(fields)} pausedAll={false} act={() => {}} onBack={() => {}} />);
    const open = pane({}); expect(open).toContain('aria-label="Pause Scout"'); expect(open).toMatch(/data-tab="chat"[^>]*aria-selected="true"/); expect(open).toContain('Opening Scout’s chat on MacBook'); expect(open.match(/role="tab"/g)).toHaveLength(3);
    const waits = pane({ waiting: [{ kind: 'lesson', id: 'l1', routine: 'Morning', at: '2026-12-19T08:00:00.000Z', text: 'Be brief' }] }); expect(waits).toMatch(/data-tab="overview"[^>]*aria-selected="true"/); expect(waits).toContain('aria-label="1 waiting for you"'); expect(waits).toContain('aria-label="Approve Scout’s lesson from Morning"');
    const none = pane({ chat: false, paused: true, state: 'paused' }); expect(none).toContain('aria-label="Resume Scout"'); expect(none).not.toContain('data-tab="chat"');
  });
  it('opens a bot’s skills, saying that it reads', () => {
    const open = renderToStaticMarkup(<LinkedBotSkills computer={computer} bot={{ id: 'b1', name: 'Scout' }} />); expect(open).toContain('Scout’s skills on MacBook'); expect(open).toContain('Reading Scout’s skills on MacBook');
  });
  it('opens a bot’s chat with a note while it reads; a picture of an app and a panel say they read', () => {
    const open = renderToStaticMarkup(<LinkedBotChat computer={computer} bot={{ id: 'b1', name: 'Scout' }} />); expect(open).toContain('Scout’s chat on MacBook'); expect(open).toContain('Opening Scout’s chat on MacBook');
    const channel = { sessionId: 's1', channel: 3, title: 'App', engine: 'claude' as const, runId: 'r', running: true, attention: null, cols: null, rows: null, preview: 'http://localhost:5173' };
    expect(renderToStaticMarkup(<LinkedPreviewPanel computer={computer} channel={channel} onClose={() => {}} />)).toContain('Taking a picture of the app on MacBook');
    expect(renderToStaticMarkup(<LinkedPanel computer={computer} title="Usage" request={(id) => ({ action: 'linked-usage', id })}>{() => null}</LinkedPanel>)).toContain('Reading MacBook');
  });
  it('holds a change to Full access for the question, and only that change', () => {
    expect(asksFullAccess({ sessionId: 's', permissions: 'full' })).toBe(true); expect(asksFullAccess({ sessionId: 's', permissions: 'edits' })).toBe(false); expect(asksFullAccess({ sessionId: 's', title: 'x' })).toBe(false);
  });
});
