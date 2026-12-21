import { readFileSync } from 'node:fs';
// A zone far from UTC (14 hours ahead), set before any date is made: a day worked out in UTC would then be the wrong day
// for most of these times, on a computer or a CI runner whose own zone is UTC too.
process.env.TZ = 'Pacific/Kiritimati';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotView } from '../../../shared/bots';
import type { BotRoomView, RoomMessage, RoomWork } from '../../../shared/bot-room';
import { botTeams } from '../../../shared/bot-teams';
import type { RoomState } from '../../state/bot-rooms';
import type { ChatThread } from '../../state/chat-store';
import { afterLead, chipOff, dayLabel, EMPTY_DRAFT, roomHeld, roomLine, roomMark, ROOM_PAGE, roomPage, roomTurn, sendsOn, stopWords, TeamRoomView, timeOf, tooLong, withMention, withoutMention, workTitle, type RoomActions, type RoomDraft, type TeamRoomViewProps } from './TeamRoom';

/** The Team room's screen (docs/bots.md, section 23), drawn as markup from what it is given. */
const view = (id: string, name: string, change: Partial<BotView> = {}) => ({ id, name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: 'C:\\Work\\App' }, instructions: 'Work.', facts: [], skills: [], apps: [],
  permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: `chat-${id}`, paused: false, routines: [], createdAt: '2026-12-01T00:00:00.000Z', memoryKey: 'bot-x', directory: 'C:\\Work\\App', nextAt: null, state: 'idle', lastRun: null, routineNext: {}, learning: { on: true, pending: 0, offers: [] }, ...change }) as unknown as BotView;
const scout = view('a', 'Scout', { title: 'Team lead', role: 'lead', lead: true }); const vera = view('b', 'Vera', { title: 'Reviewer', role: 'reviewer' }); const tess = view('c', 'Tess', { title: 'Tester', role: 'tester' });
const record = (lead: string | null, paused = false) => [{ id: 'team-1', directory: 'C:\\Work\\App', paused, lead, createdAt: '2026-12-01T00:00:00.000Z' }];
const teamOf = (bots: BotView[], lead: string | null = 'a', paused = false) => botTeams(bots, record(lead, paused))[0];
const actions = new Proxy({}, { get: () => () => {} }) as RoomActions;
/** An instant at this local time of day on a day of December 2026, whichever zone the test runs in. */
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const NOW = new Date(2026, 11, 15, 18, 0);
const person = (id: string, text: string, at = local(15, 9), to: string[] = []): RoomMessage => ({ id, at, kind: 'person', text, ask: text.replace(/^(@\w+\s+)+/, ''), to });
const work = (id: string, bot: BotView, state: RoomWork['state'], change: Partial<RoomWork> = {}): RoomWork => ({ id, at: local(15, 9, 1), kind: 'work', botId: bot.id, name: bot.name, request: 'p1', runId: `run-${id}`, sessionId: bot.chatSessionId, marker: `[Team room · request ${id.padEnd(8, '0')}]`, state, ...change });
const room = (messages: RoomMessage[], change: Partial<BotRoomView> = {}): RoomState => ({ loaded: true, error: '', view: { team: { id: 'team-1', directory: 'C:\\Work\\App', lead: 'a' }, messages, working: messages.flatMap((message) => message.kind === 'work' && (message.state === 'waiting' || message.state === 'working') ? [{ botId: message.botId, runId: message.runId, work: message.id, state: message.state }] : []), ...change } });
const draw = (change: Partial<TeamRoomViewProps> = {}) => renderToStaticMarkup(<TeamRoomView team={teamOf([scout, vera, tess])} pausedAll={false} room={room([])} threads={{}} draft={EMPTY_DRAFT} busy={false} now={NOW} actions={actions} {...change} />);
const draft = (change: Partial<RoomDraft>): RoomDraft => ({ ...EMPTY_DRAFT, ...change });
it('keeps older live jobs, approvals and their request context while paging finished work', () => {
  const marker = '[Team room · request abcd1234]';
  const messages = [person('p1', 'Check the build'), work('w1', vera, 'working', { marker }), work('w2', tess, 'waiting'),
    ...Array.from({ length: 497 }, (_, i) => person('m' + i, 'Message ' + i + '.'))];
  const html = draw({ room: room(messages), threads: { 'chat-b': thread([{ kind: 'user', id: 'u1', text: marker, images: [], at: '' },
    { kind: 'permission', id: 'p2', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true, answer: null }]) } });
  expect(html).toContain('Show earlier messages'); expect(html).not.toContain('Message 2.'); expect(html).toContain('Message 496.');
  expect(html).toContain('aria-label="Stop Vera"'); expect(html).toContain('aria-label="Stop Tess"'); expect(html).toContain('>Allow</button>');
  expect(html.match(/data-room-item=/g)).toHaveLength(ROOM_PAGE + 2);
  const more = roomPage(messages, new Set(), messages[500 - ROOM_PAGE * 2].id);
  expect(more.rows).toHaveLength(ROOM_PAGE * 2 + 2);
  const shifted = roomPage([...messages.slice(1), person('more', 'New')], new Set(), messages[more.start].id);
  expect(shifted.start).toBe(more.start - 1); expect(shifted.rows.at(-1)?.id).toBe('more');
  expect(roomPage(messages, new Set(), 'p1').rows).toEqual(messages);
});

it('shows the daily opt-in, evidence preview and active schedule controls', () => {
  expect(draw({ draft: draft({ text: '@Vera @Tess review study.md:1' }) })).toContain('Schedule daily review');
  const preview = draw({ draft: draft({ text: '/daily 09:00 @Vera @Tess review study.md:1' }) });
  expect(preview).toContain('Sending schedules');
  expect(preview).toContain('study.md each day');
  expect(preview).not.toContain('--no-evidence');
  const active = draw({ room: room([], { daily: { id: 'plan', lead: 'a', to: ['b', 'c'], time: '09:00', ask: 'review study.md:1' } }) });
  expect(active).toContain('09:00 local time - Vera, Tess');
  expect(active).toContain('review study.md:1');
  expect(active).toContain('Turn off daily review');
});

it('offers panel review only for multiple named specialists without the lead', () => {
  const render = (text: string) => draw({ draft: draft({ text }) });
  expect(render('@Vera @Tess review')).toContain('Panel review');
  expect(render('@Vera @Tess /panel review study.md:8')).toContain('committed excerpts from study.md');
  expect(render('/panel @Vera @Tess review study.md')).toContain('committed excerpts from study.md');
  expect(render('@Vera @Tess /panel --no-evidence study.md')).not.toContain('committed excerpts');
  expect(render('@Vera @Tess review study.md')).not.toContain('committed excerpts');
  expect(render('@Vera @Tess /panel review')).toMatch(/aria-pressed="true"[^>]*>Panel review/);
  expect(render('@Vera review')).not.toContain('Panel review');
  expect(render('@Scout @Tess review')).not.toContain('Panel review');
});

const thread = (items: ChatThread['items'], change: Partial<ChatThread> = {}): ChatThread => ({ runId: 'run-1', items, results: {}, busy: true, model: null, ...change });

describe('the Team room’s heading and what it says of who answers', () => {
  it('says the lead decides, that a team has no lead, that one bot answers everything, and that there are no bots', () => {
    expect(roomLine(teamOf([scout, vera]))).toBe('Ask for anything. Scout decides who does it, or you can name a bot.');
    expect(roomLine(teamOf([scout, vera], null))).toBe('This team has no lead. Name the bot you want, or choose a team lead.');
    expect(roomLine(teamOf([vera], null))).toBe('Vera is the only bot here, so it answers everything.');
    expect(roomLine({ bots: [], lead: null, paused: false })).toBe('This team has no bots yet.');
    expect(roomLine(teamOf([scout, vera], 'a', true))).toBe('The team is paused.'); expect(roomLine(teamOf([scout, vera]), true)).toBe('Every bot is paused.');
    const html = draw(); expect(html).toContain('<section class="bot-main" aria-label="Team room">'); expect(html).toContain('<h2 tabindex="-1" data-bot-fallback="true">Team room</h2><p>Ask for anything. Scout decides who does it, or you can name a bot.</p>');
  });
  it('is a log that announces only what is added, with a named message box', () => {
    const html = draw();
    expect(html).toContain('<div class="chat-thread" role="log" aria-label="Team room conversation" aria-live="polite" aria-relevant="additions text">');
    expect(html).toMatch(/<textarea rows="1" maxLength="4000" placeholder="Message the team \(Enter to send, Shift\+Enter for a new line\)" aria-label="Message to the team"><\/textarea>/);
    expect(html).toMatch(/<button type="button" class="chat-icon send" aria-label="Send" disabled="">/);
    expect(draw({ draft: draft({ text: 'hello' }) })).toMatch(/<button type="button" class="chat-icon send" aria-label="Send">/);
  });
});

describe('each kind of message', () => {
  it('draws the person’s message as theirs, with the bots it names picked out and its time in local time', () => {
    const html = draw({ room: room([person('p1', '@Vera review the latest change', local(15, 9, 5), ['b'])]) });
    expect(html).toContain('<div class="chat-message user bot-room-you" data-room-item="p1"><span class="tr-sr-only">You said:</span><p class="chat-user-text"><b class="bot-room-at">@Vera </b>review the latest change</p>');
    expect(html).toContain(`>${timeOf(local(15, 9, 5))}</span>`); expect(timeOf(local(15, 9, 5))).toMatch(/9:05|09:05/);
  });
  it('draws a hand-off as one sentence between two small pictures, and a note as Trace’s own line', () => {
    const html = draw({ room: room([person('p1', 'Review it'), { id: 'h1', at: local(15, 9, 2), kind: 'handoff', from: 'a', fromName: 'Scout', to: 'b', toName: 'Vera', note: 'review the change' }, { id: 'n1', at: local(15, 9, 3), kind: 'note', text: 'Tess is paused and did not see this.', botId: 'c' }]) });
    expect(html).toMatch(/<p class="bot-room-line" data-room-item="h1"><span class="bot-face" aria-hidden="true">.*?<\/span><span>Scout handed this to Vera<\/span><span class="bot-face" aria-hidden="true">.*?<\/span><\/p>/);
    expect(html).toContain('<p class="bot-room-line" data-room-item="n1">Tess is paused and did not see this.</p>');
  });
  it('draws a bot’s finished work as its result, with how it ended in words and no Stop', () => {
    const html = draw({ room: room([person('p1', '@Vera review the latest change'), work('w1', vera, 'done', { text: 'It reads **well**.', endedAt: local(15, 9, 6) })]) });
    expect(html).toContain('<article class="bot-room-msg done" data-room-item="w1" data-room-work="b" data-state="done">');
    expect(html).toContain('<p class="bot-room-by"><b>Vera</b><span>Reviewer</span>'); expect(html).toContain('<strong>well</strong>');
    expect(html).toContain('<span class="bot-room-work-title">review the latest change</span><span class="ui-badge success">Done</span></div>'); expect(html).not.toContain('data-room-stop');
  });
  it('shows failed and stopped work as what they are, in the host’s words', () => {
    const html = draw({ room: room([person('p1', '@Vera @Tess check it'), work('w1', vera, 'failed', { text: 'The bot’s reply ended with an error.' }), work('w2', tess, 'stopped', { text: 'Stopped by you.' })]) });
    expect(html).toContain('<p class="bot-room-reason failed">The bot’s reply ended with an error.</p>'); expect(html).toContain('<span class="ui-badge danger">Failed</span>');
    expect(html).toContain('<p class="bot-room-reason stopped">Stopped by you.</p>'); expect(html).toContain('<span class="ui-badge neutral">Stopped</span>');
  });
  it('says what the lead is doing while it decides, and what a request handed on came with', () => {
    const html = draw({ room: room([person('p1', 'Review the latest change'), work('w1', scout, 'working', { routing: true }), work('w2', vera, 'waiting', { from: { botId: 'a', name: 'Scout', note: 'review the change' } })]) });
    expect(html).toContain('<span class="bot-room-work-title">Deciding who does this</span>'); expect(html).toContain('<p class="bot-room-from">Scout handed it on: review the change</p>');
    expect(workTitle({ routing: true, state: 'done' }, { ask: 'Review the latest change' })).toBe('Review the latest change'); expect(workTitle({ state: 'working' }, undefined)).toBe('A team room request');
    expect(workTitle({ state: 'working' }, { ask: 'x'.repeat(80) })).toHaveLength(60);
  });
  it('divides the days by the computer’s own date, never UTC’s', () => {
    // 23:30 yesterday and 00:10 today, local: one instant apart by forty minutes, and on two days here whatever UTC says.
    const html = draw({ room: room([person('p1', 'late', local(14, 23, 30)), person('p2', 'early', local(15, 0, 10)), person('p3', 'again', local(15, 9))]) });
    expect(html.match(/<p class="bot-room-day">[^<]*<\/p>/g)).toEqual(['<p class="bot-room-day">Yesterday</p>', '<p class="bot-room-day">Today</p>']);
    expect(dayLabel(local(15, 0, 10), NOW)).toBe('Today'); expect(dayLabel(local(14, 23, 30), NOW)).toBe('Yesterday');
    // The test's zone is not UTC, and these two instants are one UTC day: only the computer's own date parts them.
    expect(new Date().getTimezoneOffset()).toBe(-840); expect(local(14, 23, 30).slice(0, 10)).toBe(local(15, 0, 10).slice(0, 10));
    expect(timeOf(local(15, 0, 10))).toMatch(/^(12:10\s?AM|0?0:10)$/i);
    const older = dayLabel(local(3, 12), NOW); expect(older).toMatch(/3/); expect(older).not.toMatch(/UTC|GMT|Z$/); expect(dayLabel(new Date(2025, 5, 3, 12).toISOString(), NOW)).toMatch(/2025/);
  });
});

describe('work under way', () => {
  it('mirrors the bot’s turn from its own chat: tool cards and the reply as it is written, with Stop named after the bot', () => {
    const marker = '[Team room · request abcd1234]';
    const items: ChatThread['items'] = [{ kind: 'user', id: 'u0', text: 'an earlier message', images: [], at: '' }, { kind: 'assistant', id: 'a0', blocks: [{ type: 'text', text: 'An earlier reply.' }], streaming: '' },
      { kind: 'user', id: 'u1', text: `${marker}\n\nThe person asks you, in the team room:\nreview the latest change`, images: [], at: '' },
      { kind: 'assistant', id: 'a1', blocks: [{ type: 'tool', id: 't1', name: 'Bash', input: { command: 'git diff' } }], streaming: 'Looking at the diff' }];
    const html = draw({ room: room([person('p1', '@Vera review the latest change'), work('w1', vera, 'working', { marker })]), threads: { 'chat-b': thread(items) } });
    expect(html).toContain('<div class="bot-room-steps"><div class="chat-message assistant "><span class="tr-sr-only">Vera said:</span><details class="chat-tool  running">'); expect(html).toContain('<strong>Bash</strong>'); expect(html).toContain('Looking at the diff');
    // Only that turn: what was said in its chat before is not the room's.
    expect(html).not.toContain('An earlier reply.'); expect(html).not.toContain('The person asks you, in the team room');
    expect(html).toMatch(/<button type="button" class="button danger small" data-room-stop="b" aria-label="Stop Vera" title="Stop what Vera is doing for the team room now"><svg[^>]*>.*?<\/svg>Stop<\/button>/);
    expect(roomTurn(thread(items), marker)?.map((item) => item.id)).toEqual(['a1']); expect(roomTurn(thread(items), '[Team room · request 00000000]')).toBeNull(); expect(roomTurn(undefined, marker)).toBeNull();
  });
  it('offers a single decision only for matching pending reads in the same panel and project', () => {
    const bots = [vera, tess].map((bot) => view(bot.id, bot.name, { engine: { engine: 'codex', model: '' } }));
    const team = teamOf([scout, ...bots]);
    const render = (mode = '') => {
      const panel = (id: string) => ({ ...person(id, 'review', undefined, ['b', 'c']), panelLead: 'a', revision: 'a'.repeat(40) });
      const cards = bots.map((bot, i) => work(String(i + 1), bot, 'working', { request: i && mode === 'other' ? 'p2' : 'p1' }));
      const threads = Object.fromEntries(cards.map((card, i) => [card.sessionId, thread([
        { kind: 'user', id: 'u', text: card.marker, images: [], at: '' },
        { kind: 'permission', id: 'codex-run-1-' + i, toolName: 'Shell', description: 'read',
          input: { command: i && mode === 'wrapper' ? 'wrapped command' : 'git show HEAD', panelGitRead: i && mode === 'different' ? 'git status' : 'git show HEAD', panelReadDirectory: i && mode === 'folder' ? '/else' : team.directory },
          canAllowEdits: true, answer: i && mode === 'answered' ? 'denied' : null },
      ], { runId: i && mode === 'stale' ? 'run-2' : 'run-1' })]));
      return draw({ team, threads, pausedAll: mode === 'paused', room: room([panel('p1'), panel('p2'), ...cards]) });
    };
    expect(render()).toContain('Allow once for 2 reviewers');
    expect(render('wrapper')).toContain('Allow once for 2 reviewers'); expect(render('wrapper')).toContain('wrapped command');
    for (const mode of ['other', 'different', 'folder', 'answered', 'stale', 'paused']) expect(render(mode)).not.toContain('Allow once for');
  });

  it('shows an approval the bot asks for during its room turn, where it can be answered', () => {
    const marker = '[Team room · request abcd1234]';
    const items: ChatThread['items'] = [{ kind: 'user', id: 'u1', text: `${marker}\n\nwrite it`, images: [], at: '' }, { kind: 'permission', id: 'p9', toolName: 'Write', description: 'notes.txt', input: { file_path: 'notes.txt' }, canAllowEdits: true, answer: null }];
    const html = draw({ room: room([person('p1', '@Vera write it'), work('w1', vera, 'working', { marker })]), threads: { 'chat-b': thread(items) } });
    expect(html).toMatch(/>Allow<\/button>/); expect(html).toContain('notes.txt');
  });
  it('shows the work message’s own state when this window has no events of the turn, and its steps folded once it is done', () => {
    const working = draw({ room: room([person('p1', '@Vera review it'), work('w1', vera, 'working')]) });
    expect(working).toContain('<p class="chat-working"><span class="chat-dots" aria-hidden="true"><i></i><i></i><i></i></span>Working…</p>'); expect(working).toContain('aria-label="Stop Vera"');
    const marker = '[Team room · request abcd1234]';
    const done = draw({ room: room([person('p1', '@Vera review it'), work('w1', vera, 'done', { marker, text: 'Fine.' })]), threads: { 'chat-b': thread([{ kind: 'user', id: 'u1', text: marker, images: [], at: '' }, { kind: 'assistant', id: 'a1', blocks: [{ type: 'tool', id: 't1', name: 'Bash', input: { command: 'git diff' } }, { type: 'text', text: 'Fine.\nLesson: check first' }], streaming: '' }], { busy: false }) } });
    expect(done).toContain('<details class="ui-how bot-room-did"><summary>What Vera did</summary>'); expect(done).not.toContain('aria-label="Stop Vera"'); expect(done).not.toContain('git diff');
    // A turn that was only its reply has nothing more to show than the result.
    const plain = draw({ room: room([person('p1', '@Vera review it'), work('w1', vera, 'done', { marker, text: 'Fine.' })]), threads: { 'chat-b': thread([{ kind: 'user', id: 'u1', text: marker, images: [], at: '' }, { kind: 'assistant', id: 'a1', blocks: [{ type: 'text', text: 'Fine.' }], streaming: '' }], { busy: false }) } });
    expect(plain).not.toContain('bot-room-did'); expect(plain).toContain('<div class="chat-message assistant bot-room-result">');
  });
  it('shows a request waiting behind a busy bot: the host’s note, then the waiting block with Stop, and the host’s reason when it waits for more', () => {
    const html = draw({ room: room([person('p1', '@Vera first'), work('w1', vera, 'working'), person('p2', '@Vera second', local(15, 9, 4)), { id: 'n1', at: local(15, 9, 4), kind: 'note', text: 'Vera is in the middle of “first”. It will do this as soon as that is done.', botId: 'b' }, work('w2', vera, 'waiting', { request: 'p2' })]) });
    expect(html).toContain('Vera is in the middle of “first”. It will do this as soon as that is done.</p>');
    expect(html).toContain('<span class="bot-room-work-title">second</span><span class="ui-badge warning">Waiting</span>'); expect(html).toContain('<p class="bot-room-wait">Vera will start this as soon as it is free.</p>');
    expect(html).toContain('title="Vera has not started this yet: Stop takes it off its list"');
    expect(draw({ room: room([person('p1', '@Vera first'), work('w1', vera, 'waiting', { text: 'Waiting: all 8 bots’ chats are busy. It goes as soon as one is free.' })]) })).toContain('<p class="bot-room-wait">Waiting: all 8 bots’ chats are busy. It goes as soon as one is free.</p>');
  });
  it('keeps Stop for work the host still lists when its message says otherwise or cannot be shown', () => {
    // The teams' records cannot be read: no message is shown, the bots' room work still is, by bot.
    const html = draw({ room: room([], { teamsUnread: true, team: { id: null, directory: 'C:\\Work\\App', lead: null }, working: [{ botId: 'b', runId: 'r1', work: 'w1', state: 'working' }] }) });
    expect(html).toContain('Vera is working on a request from this room.'); expect(html).toMatch(/data-room-stop="b" aria-label="Stop Vera"/);
  });
});

describe('the message box', () => {
  it('offers each bot to name, with the ones named said so, and never names one twice', () => {
    const bots = [scout, vera, tess];
    expect(withMention('review this', vera, bots)).toBe('@Vera review this'); expect(withMention('', vera, bots)).toBe('@Vera ');
    // Several may be named: each goes to the front, where the host reads names.
    expect(withMention('@Tess review this', vera, bots)).toBe('@Vera @Tess review this'); expect(withMention('@Vera @Tess review this', vera, bots)).toBe('@Vera @Tess review this');
    // A name later in the text is only text to the host, so the chip still puts it in front.
    expect(withMention('ask @Vera about this', vera, bots)).toBe('@Vera ask @Vera about this');
    const html = draw({ draft: draft({ text: '@Vera review this' }) });
    expect(html).toContain('<div class="bot-room-picks" role="group" aria-label="Name a bot"><span class="bot-asks-lead">Name a bot</span>');
    expect(html).toMatch(/data-room-name="b" aria-pressed="true" title="Vera is named: this goes straight to it. Press again to take its name off" aria-label="Name Vera"/); expect(html).toMatch(/data-room-name="c" aria-pressed="false" title="Send this straight to Tess" aria-label="Name Tess"/);
  });
  it('turns a chip off, with why, for a paused bot and for a Gemini CLI bot', () => {
    const quill = view('d', 'Quill', { engine: { engine: 'gemini', model: '' } as BotView['engine'] }); const paused = view('c', 'Tess', { paused: true, state: 'paused' });
    expect(chipOff(paused)).toBe('Tess is paused'); expect(chipOff(quill)).toBe('Quill is a Gemini CLI bot, which has no chat in Trace, so it cannot take requests here'); expect(chipOff(vera)).toBeNull();
    const html = draw({ team: teamOf([scout, paused, quill]) });
    expect(html).toMatch(/data-room-name="c" aria-pressed="false" disabled="" title="Tess is paused"/); expect(html).toMatch(/data-room-name="d" aria-pressed="false" disabled="" title="Quill is a Gemini CLI bot/);
  });
  it('offers the one-click questions, and no chips for a team of one', () => {
    const html = draw();
    expect(html).toContain('<div class="bot-asks" role="group" aria-label="Ask the team"><span class="bot-asks-lead">Ask the team</span><button type="button" class="button secondary small">What needs me today?</button><button type="button" class="button secondary small">Review the latest change</button><button type="button" class="button secondary small">Run every check</button><button type="button" class="button secondary small">Draft the release note</button></div>');
    const one = draw({ team: teamOf([vera], null) });
    expect(one).toContain('<p>Vera is the only bot here, so it answers everything.</p>'); expect(one).not.toContain('bot-room-picks'); expect(one).toContain('placeholder="Message Vera (Enter to send, Shift+Enter for a new line)"');
  });
  it('says what the host refused as a sentence, as an alert', () => {
    expect(draw({ draft: draft({ text: '@Rex hello', error: 'No bot in this team is called Rex. Check the name after @.' }) })).toContain('<p class="chat-notice error" role="alert">No bot in this team is called Rex. Check the name after @.</p>');
    expect(draw({ draft: draft({ text: '@Vera', error: 'Write what you want after the name.' }) })).toContain('role="alert">Write what you want after the name.</p>');
  });
  it('with no lead: says so, offers each bot as a way to send the message, and a way to choose a lead', () => {
    const noLead = teamOf([scout, vera, tess], null); const error = 'This team has no lead. Name the bot you want, or choose a team lead.';
    const html = draw({ team: noLead, draft: draft({ text: 'Review it', error, noLead: 'Review it' }) });
    expect(html).toContain(`<p class="chat-notice error" role="alert">${error}</p>`);
    expect(html).toContain('<div class="bot-room-nolead" role="group" aria-label="Send it to a bot, or choose a team lead"><div class="bot-asks"><span class="bot-asks-lead">Send it to</span>');
    expect(html.match(/data-room-resend="[abc]" title="Send your message to (Scout|Vera|Tess)" aria-label="Send it to (Scout|Vera|Tess)"/g)).toHaveLength(3);
    expect(html).toContain('<button type="button" class="quiet-button small" data-room-lead="true" aria-expanded="false">Choose a team lead</button>');
    const choosing = draw({ team: noLead, draft: draft({ text: 'Review it', error, noLead: 'Review it', choosing: true }) });
    expect(choosing).toContain('<span class="bot-asks-lead">Who leads the team?</span>'); expect(choosing.match(/data-room-make-lead="[abc]" aria-label="Make (Scout|Vera|Tess) the team lead"/g)).toHaveLength(3); expect(choosing).toContain('>Not now</button>');
    // Nothing of it without the refusal.
    expect(draw({ team: noLead })).not.toContain('bot-room-nolead');
    // A paused bot is not offered the message.
    const paused = view('c', 'Tess', { paused: true, state: 'paused' });
    expect(draw({ team: teamOf([scout, vera, paused], null), draft: draft({ error, noLead: 'Review it' }) })).toMatch(/data-room-resend="c" disabled="" title="Tess is paused"/);
  });
});

describe('when nothing can be sent, and when nothing can be shown', () => {
  it('is off with the reason while the team is paused, with Resume the team beside it', () => {
    const paused = teamOf([scout, vera], 'a', true); const html = draw({ team: paused });
    expect(roomHeld(paused, false, null)).toBe('The App team is paused. Resume the team to ask it.');
    expect(html).toMatch(/<textarea rows="1" maxLength="4000" disabled="" placeholder="The App team is paused\. Resume the team to ask it\."/); expect(html).toMatch(/aria-label="Send" disabled=""/);
    expect(html).toMatch(/<p class="chat-notice bot-held" role="status">The App team is paused\. Resume the team to ask it\.<button type="button" class="button secondary small"><svg[^>]*>.*?<\/svg>Resume the team<\/button><\/p>/);
    expect(html).toContain('disabled="" title="The App team is paused. Resume the team to ask it.">What needs me today?</button>');
    expect(html).toMatch(/data-room-name="a" aria-pressed="false" disabled="" title="The App team is paused/);
    expect(html).toContain('<p class="ui-banner warning" role="status">The App team is paused. What its bots were doing was stopped, and they do nothing, their chats included, until you resume the team.</p>');
    // Every bot paused: off too, with what turns them back on.
    expect(roomHeld(teamOf([scout, vera]), true, null)).toBe('Every bot is paused, so nobody would see a message. Turn bots back on first.');
  });
  it('an empty team says to add a bot, and its box is off with the reason', () => {
    const empty = botTeams([], [{ id: 'team-9', directory: 'E:\\New\\Viewer', paused: false, lead: null, createdAt: '2026-12-01T00:00:00.000Z' }])[0];
    const html = draw({ team: empty, room: room([], { team: { id: 'team-9', directory: 'E:\\New\\Viewer', lead: null } }) });
    expect(html).toContain('<p>This team has no bots yet.</p>'); expect(html).toContain('<h3>No bots in Viewer yet</h3>'); expect(html).toMatch(/<button type="button" class="button primary"><svg[^>]*>.*?<\/svg>Add a bot<\/button>/);
    expect(html).toMatch(/<textarea rows="1" maxLength="4000" disabled="" placeholder="Add a bot to start\."/); expect(html).not.toContain('Ask the team'); expect(html).not.toContain('bot-room-picks');
    expect(html).toContain('This team has no bots yet, so there is nobody to ask.');
  });
  it('a room nobody has written in says so; one being read says that', () => {
    expect(draw()).toContain('<p class="bot-none bot-room-empty">Nothing has been asked here yet. Ask the team for something below, or name the bot you want.</p>');
    const reading = draw({ room: undefined }); expect(reading).toContain('<p class="bot-none" role="status">Reading the team room…</p>'); expect(reading).not.toContain('Nothing has been asked here yet');
  });
  it('never shows an unreadable room as an empty one: it says the messages could not be read, with Read again', () => {
    const html = draw({ room: room([], { unreadable: true }) });
    expect(html).toContain('<p>The team room’s messages could not be read, so none of them is shown here. The file was left as it is; nothing in it was deleted.</p>'); expect(html).toMatch(/Read again<\/button>/);
    expect(html).not.toContain('Nothing has been asked here yet');
  });
  it('says the teams’ records cannot be read, shows no room, and takes no message', () => {
    const html = draw({ room: room([], { teamsUnread: true, team: { id: null, directory: 'C:\\Work\\App', lead: null } }) });
    expect(html).toContain('The teams’ records cannot be read, so which room is this team’s is not known and none of it is shown.'); expect(html).not.toContain('Nothing has been asked here yet');
    expect(html).toMatch(/<textarea rows="1" maxLength="4000" disabled="" placeholder="The teams’ records cannot be read, so the team room cannot be used until they are started again\."/);
  });
  it('says why the room could not be read at all, keeping what it showed', () => {
    const html = draw({ room: { ...room([person('p1', 'hello')]), error: 'Bots are unavailable: Trace’s storage could not be opened.' } });
    expect(html).toContain('<p>The team room could not be read: Bots are unavailable: Trace’s storage could not be opened.</p>'); expect(html).toContain('data-room-item="p1"');
  });
  it('says New messages on the way back down when something arrived while the person had scrolled up', () => {
    expect(draw({ away: true, newer: true })).toMatch(/<button type="button" class="chat-latest quiet-button small"><svg[^>]*>.*?<\/svg>New messages<\/button>/);
    expect(draw({ away: true })).toMatch(/<\/svg>Latest<\/button>/); expect(draw()).not.toContain('chat-latest');
  });
});

describe('the room’s styles', () => {
  const css = readFileSync(new URL('../../styles/bots.css', import.meta.url), 'utf8');
  it('fills the middle as a bot’s conversation does, on the window, and stills its spinner with reduced motion', () => {
    expect(css).toContain('.bot-room { flex: 1; min-height: 0; display: flex; flex-direction: column; }'); expect(css).toContain('.bot-room > .chat-view { flex: 1; background: var(--tr-bg); }');
    expect(css).toContain('@media (prefers-reduced-motion: reduce) { .bot-room-spin { animation: none; } }');
  });
});

describe('what the room’s box and cards do, as the functions they call', () => {
  const bots = [scout, vera, tess];
  it('a chip is a switch: pressed again it takes that bot’s name off the front, keeping the others and the message', () => {
    expect(withoutMention('@Vera review this', vera, bots)).toBe('review this'); expect(withoutMention('@Vera @Tess review this', vera, bots)).toBe('@Tess review this');
    expect(withoutMention('@Tess, @Vera: review this', tess, bots)).toBe('@Vera review this'); expect(withoutMention('@Vera ', vera, bots)).toBe('');
    // Not named at the front: nothing to take off (a name later in the text is only text).
    expect(withoutMention('ask @Vera about this', vera, bots)).toBe('ask @Vera about this'); expect(withoutMention('review', vera, bots)).toBe('review');
    expect(withoutMention(withMention('review this', vera, bots), vera, bots)).toBe('review this');
  });
  it('sends on Enter alone: Shift+Enter is a new line, and nothing is sent while an IME is composing', () => {
    expect(sendsOn({ key: 'Enter', shiftKey: false, isComposing: false })).toBe(true); expect(sendsOn({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(sendsOn({ key: 'Enter', shiftKey: true, isComposing: false })).toBe(false); expect(sendsOn({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(false); expect(sendsOn({ key: 'a', shiftKey: false })).toBe(false);
  });
  it('says how much to cut when a bot’s name put before a message takes it past 4,000 characters, as a sentence', () => {
    const full = 'x'.repeat(4000); expect(tooLong(full)).toBe(''); expect(tooLong(` ${full} `)).toBe('');
    expect(tooLong(withMention(full, vera, bots))).toBe('This message is 6 characters too long to send (4,000 at most, a bot’s name before it counted). Shorten it by 6 and send it again.');
    expect(tooLong(`${full}y`)).toMatch(/^This message is 1 character too long/);
  });
  it('says what Stop did: a turn stopped, a request taken off the list, or nothing left to stop', () => {
    expect(stopWords('Vera', { running: true, waiting: 0 })).toBe('Vera stopped.'); expect(stopWords('Vera', { running: false, waiting: 1 })).toBe('Taken off Vera’s list: it will not start that.');
    expect(stopWords('Vera', { running: false, waiting: 0 })).toBe('Nothing was stopped: Vera had already finished that.');
  });
  it('puts the message in the box once a lead is chosen for it, and never sends it by itself', () => {
    expect(afterLead(draft({ noLead: 'Review it', choosing: true, error: 'This team has no lead.' }))).toEqual({ ...EMPTY_DRAFT, text: 'Review it' });
    // Something else written meanwhile is kept.
    expect(afterLead(draft({ text: 'other words', noLead: 'Review it', choosing: true }))).toMatchObject({ text: 'other words', noLead: null, choosing: false });
  });
  it('knows a card that changed where it stands, not only a message added: what New messages goes by', () => {
    const asked = person('p1', 'check'); const before = roomMark([asked, work('w1', vera, 'working')]);
    expect(roomMark([asked, work('w1', vera, 'working')])).toBe(before);
    expect(roomMark([asked, work('w1', vera, 'done', { text: 'Fine.' })])).not.toBe(before); expect(roomMark([asked, work('w1', vera, 'working'), person('p2', 'more')])).not.toBe(before);
  });
  it('each card’s Stop names its own work message, and the turn it mirrors is the one whose head is its marker', () => {
    const stops: [string, string][] = []; const mine = { ...actions, stop: (bot: { id: string }, id: string) => { stops.push([bot.id, id]); } } as RoomActions;
    // Drawn with a Stop on each: one working, one waiting. (The press itself is a click: the smoke's.)
    const html = draw({ room: room([person('p1', '@Vera a'), work('w1', vera, 'working'), work('w2', vera, 'waiting')]), actions: mine });
    expect(html.match(/data-room-item="w\d" data-room-work="b"/g)).toEqual(['data-room-item="w1" data-room-work="b"', 'data-room-item="w2" data-room-work="b"']); expect(html.match(/data-room-stop="b"/g)).toHaveLength(2);
    expect(html).toContain('title="Vera has not started this yet: Stop takes it off its list"');
    const mark = work('w1', vera, 'working').marker; const turn = thread([{ kind: 'user', id: 'u0', text: `what is ${mark}?`, images: [], at: '' }, { kind: 'assistant', id: 'a0', blocks: [{ type: 'text', text: 'A head.' }], streaming: '' }]);
    expect(roomTurn(turn, mark)).toBeNull();
  });
  it('keeps the team’s lists and banners out of what the log announces, and does not announce a room’s history as it is first read', () => {
    const html = draw({ room: room([person('p1', 'hello')]), lead: <p>Needs you</p> });
    expect(html).toContain('<div class="bot-col bot-lead bot-room-lead" aria-live="off">'); expect(html).toContain('role="log" aria-label="Team room conversation" aria-live="polite"');
    expect(draw({ room: room([person('p1', 'hello')]), quiet: true })).toContain('role="log" aria-label="Team room conversation" aria-live="off"');
  });
});
