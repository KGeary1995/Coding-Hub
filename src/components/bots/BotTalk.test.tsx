import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotRun, BotView, Routine } from '../../../shared/bots';
import type { BotChatView } from '../../../shared/bot-chat';
import { botTeams } from '../../../shared/bot-teams';
import { useBotChats } from '../../state/bot-chats';
import { useChatStore } from '../../state/chat-store';
import { createSession, useWorkspaceStore } from '../../state/workspace-store';
import type { BotActions } from './BotDesk';
import { BotTeamsView, type BotTeamsViewProps } from './BotTeams';
import { runMessage } from './BotTalk';

const routine = (id: string, name: string): Routine => ({ id, name, instruction: 'Look.', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'UTC' }, target: 'chat', paused: false, checkedAt: '2026-12-01T00:00:00.000Z' });
const view = (id: string, name: string, change: Partial<BotView> = {}) => ({ id, name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: 'C:\\Work\\App' }, instructions: 'Lead.', facts: [], skills: [], apps: [],
  permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: `chat-${id}`, paused: false, routines: [], createdAt: '2026-12-01T00:00:00.000Z', memoryKey: 'bot-x', directory: 'C:\\Work\\App', nextAt: null, state: 'idle', lastRun: null, routineNext: {}, learning: { on: true, pending: 0, offers: [] }, ...change }) as unknown as BotView;
const actions = new Proxy({}, { get: () => () => {} }) as BotActions;
const scout = view('a', 'Scout', { title: 'Team lead', role: 'lead', routines: [routine('r1', 'Morning check')] }); const vera = view('b', 'Vera', { title: 'Reviewer', role: 'reviewer' });
const other = view('c', 'Quill', { folder: { kind: 'project', directory: 'D:\\Sites\\Academy' } });
const bots = [scout, vera, other]; const teams = botTeams(bots); const app = teams.find((team) => team.name === 'App')!;
const draw = (change: Partial<BotTeamsViewProps> = {}) => renderToStaticMarkup(<BotTeamsView teams={teams} team={app} bot={scout} data={{ bots, pausedAll: false }} learned={{}} runs={{}} tab="about" panelOpen={false} busy={false} started={null} local="UTC" agentName={() => 'Claude Code'} actions={actions} chats={useBotChats.getState().chats} unread={useBotChats.getState().unread} tiles={new Set(useWorkspaceStore.getState().sessions.map((session) => session.id))} {...change} />);
const part = (html: string, start: string, end: string) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
const chat = (change: Partial<BotChatView>): BotChatView => ({ botId: 'a', name: 'Scout', sessionId: 'chat-a', team: app.key, status: 'running', runId: 'run-1', config: { engine: 'claude', chat: true, permissions: 'ask', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cwd: 'C:\\Work\\App', resumed: false, busy: false, waiting: null, queued: 0, error: null, saved: false, ...change });
afterEach(() => { useBotChats.setState({ chats: {}, unread: {}, loaded: false }); useWorkspaceStore.setState({ sessions: [] }); useChatStore.setState({ threads: {} }); });

describe('a bot’s conversation on the Bots page (docs/bots.md, section 22)', () => {
  it('leads with its role: what it does and the questions to ask it', () => {
    const main = part(draw(), '<section class="bot-main"', '</section><button type="button" class="bot-scrim"');
    expect(main).toContain('<h3>Scout, Team lead</h3><p>Briefs you each morning and hands work to the right bot</p>');
    expect(main).toContain('<span class="bot-asks-lead">Ask Scout</span><button type="button" class="button secondary small">What needs me today?</button><button type="button" class="button secondary small">What is everyone working on?</button><button type="button" class="button secondary small">Plan this week</button>');
  });
  it('is paused: the message box, Send and the questions are off with the reason, and Resume is beside it', () => {
    const paused = view('a', 'Scout', { title: 'Team lead', role: 'lead', paused: true, state: 'paused' });
    const main = part(draw({ bot: paused, data: { bots: [paused, vera, other], pausedAll: false } }), '<section class="bot-main"', '</section><button type="button" class="bot-scrim"');
    expect(main).toContain('<p class="chat-notice bot-held" role="status">Scout is paused. Resume it to talk to it.<button type="button" class="button secondary small"><svg');
    expect(main).toMatch(/<textarea rows="1" disabled="" placeholder="Scout is paused. Resume it to talk to it."/); expect(main).toMatch(/aria-label="Send" disabled=""/);
    expect(main).toContain('disabled="" title="Scout is paused. Resume it to talk to it.">What needs me today?</button>');
    // Every bot paused (Pause all) holds routines, not chats (docs/bots.md, section 7).
    expect(draw({ data: { bots, pausedAll: true } })).not.toContain('bot-held');
  });
  it('says so, with the way to it, while its chat is still a channel in the workspace', () => {
    useWorkspaceStore.setState({ sessions: [{ ...createSession('claude'), id: 'chat-a' }] });
    const main = part(draw(), '<section class="bot-main"', '</section><button type="button" class="bot-scrim"');
    expect(main).toContain('Scout’s chat is open as a channel in the workspace. Write to it there. Once you close that channel, its chat is here, on the same conversation.'); expect(main).toContain('Go to its channel</button>');
    expect(main).not.toContain('<textarea');
  });
  it('shows what its chat is doing in the roster and the header, its unread replies quieter than Needs you, and both in the rail', () => {
    useBotChats.setState({ chats: { 'chat-a': chat({ waiting: { message: 'Approve Write: notes.txt', at: '2026-12-15T10:00:00Z' } }), 'chat-b': chat({ botId: 'b', name: 'Vera', sessionId: 'chat-b', busy: true }) }, unread: { b: 2, c: 1 } });
    const html = draw(); const roster = part(html, '<nav class="bot-roster"', '</nav>'); const rail = part(html, '<nav class="bot-rail"', '</nav>');
    expect(roster).toContain('aria-label="Scout, Team lead, Needs you: Approve Write: notes.txt"'); expect(roster).toContain('<span class="bot-member-doing needs">Needs you: Approve Write: notes.txt</span>');
    expect(roster).toContain('aria-label="Vera, Reviewer, Replying in its chat, 2 new"'); expect(roster).toContain('<span class="ui-count done bot-member-new" aria-hidden="true">2</span>');
    expect(rail).toContain('aria-label="App, 2 bots, 1 chat waiting for you, 2 new"'); expect(rail).toContain('<span class="ui-count waiting">1</span>');
    // A reply unread in another team: a dot on its button (never on the team shown), and its words.
    expect(rail).toContain('aria-label="Academy, 1 bot, 1 new"'); expect(rail.match(/bot-rail-new/g)).toHaveLength(1);
    // The header's Stop shows while its chat replies.
    expect(part(draw({ bot: vera }), '<header class="bot-main-head"', '</header>')).toContain('Stop</button>');
  });
  it('finds a chat run’s message in its conversation, by its routine’s first line, a hand-off’s or a channel’s message’s', () => {
    useChatStore.setState({ threads: { 'chat-a': { runId: 'r', items: [{ kind: 'user', id: 'm1', text: '[Routine "Morning check" · schedule]\n\nLook.', images: [], at: '' }, { kind: 'user', id: 'm2', text: '[Handoff from "Vera" · chain 0a1b2c3d · step 2/4]\n\nA job.', images: [], at: '' }, { kind: 'user', id: 'm3', text: '[Message from CH1 (Fix the login) · 0a1b2c3d]\n\nCheck it.', images: [], at: '' }], results: {}, busy: false, model: null } } });
    const run = (id: string, at: string, change: Partial<BotRun> = {}): BotRun => ({ id, botId: 'a', routineId: 'r1', trigger: 'schedule', at, startedAt: at, where: 'chat', result: 'done', note: '', ...change });
    expect(runMessage(scout, run('one', '2026-12-15T08:00:00Z'))).toBe('m1');
    expect(runMessage(scout, run('h', '2026-12-15T08:00:00Z', { routineId: 'h', trigger: 'handoff from Vera, chain 0a1b2c3d · step 2/4' }))).toBe('m2');
    expect(runMessage(scout, run('c', '2026-12-15T08:00:00Z', { routineId: 'c', trigger: 'message from CH1 (Fix the login), chain 0a1b2c3d' }))).toBe('m3');
    expect(runMessage(scout, run('by-hand', '2026-12-15T08:00:00Z', { trigger: 'run by hand' }))).toBeNull();
    // The routine ran three times: each run is its own message, counted back from the newest; one that never reached the chat (held, skipped) is not counted.
    useChatStore.setState({ threads: { 'chat-a': { runId: 'r', items: ['m1', 'm2', 'm3'].map((id) => ({ kind: 'user' as const, order: 0, id, text: '[Routine "Morning check" · schedule]\n\nLook.', images: [], at: '' })), results: {}, busy: false, model: null } } });
    const runs = [run('mon', '2026-12-14T08:00:00Z'), run('tue', '2026-12-15T08:00:00Z'), run('skipped', '2026-12-15T12:00:00Z', { result: 'skipped', where: undefined, startedAt: undefined }), run('wed', '2026-12-16T08:00:00Z')];
    expect(runs.filter((item) => item.where === 'chat').map((item) => runMessage(scout, item, runs))).toEqual(['m1', 'm2', 'm3']);
    // A run from before what the conversation shows is not there.
    expect(runMessage(scout, run('old', '2026-12-01T08:00:00Z'), [...runs, run('old', '2026-12-01T08:00:00Z')])).toBeNull();
  });
});
