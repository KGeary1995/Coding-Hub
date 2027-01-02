import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotRun, BotView, Routine } from '../../../shared/bots';
import type { BotLearningView, LearnedItem } from '../../../shared/bot-learning';
import { botTeams } from '../../../shared/bot-teams';
import { TEAM_OVERVIEW, type BotTab } from '../../state/bot-store';
import { firedWords, PAUSED_ALL_RUN, PAUSED_NOTE, RunsList, when } from '../BotsPanel';
import { BotDesk, comingUp, lastRunWords, latestWork, tabAfter, TeamSections, whileBusy, type BotActions } from './BotDesk';
import { botFacts, BotTeamsView, inField, memberAfter, under, type BotTeamsViewProps } from './BotTeams';
import { BotsPage, movedTeam, pageShows } from './BotsPage';

const routine = (id: string, name: string, change: Partial<Routine> = {}): Routine => ({ id, name, instruction: 'Look.', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'UTC' }, target: 'chat', paused: false, checkedAt: '2026-12-01T00:00:00.000Z', ...change });
const view = (id: string, name: string, change: Partial<BotView> = {}) => ({ id, name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: 'C:\\Work\\App' }, instructions: '', facts: [], skills: [], apps: [],
  permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: id, paused: false, routines: [], createdAt: '2026-12-01T00:00:00.000Z', memoryKey: 'bot-x', directory: 'C:\\Work\\App', nextAt: null, state: 'idle', lastRun: null, routineNext: {}, learning: { on: true, pending: 0, offers: [] }, ...change }) as unknown as BotView;
const run = (id: string, routineId: string, change: Partial<BotRun> = {}): BotRun => ({ id, botId: 'a', routineId, trigger: 'schedule', at: '2026-12-14T09:00:00.000Z', result: 'done', note: 'Replied in the bot’s chat.', ...change });
const lesson = (id: string, change: Partial<LearnedItem> = {}): LearnedItem => ({ id, kind: 'lesson', status: 'pending', routineId: 'r1', routine: 'Morning check', run: { id: 'run', at: '2026-12-14T09:00:00.000Z' }, at: '2026-12-14T09:05:00.000Z', text: 'Wait for CI.', ...change });
const actions = new Proxy({}, { get: () => () => {} }) as BotActions;

const scout = view('a', 'Scout', { title: 'Team lead', instructions: '\nYou lead this team.\nKeep it short.', skills: [{ name: 'Read check results', description: 'Find the first step that failed', instructions: 'Steps.' }],
  routines: [routine('r1', 'Morning check'), routine('r2', 'Watch for failing checks', { trigger: { kind: 'github', repos: ['o/r'], events: ['checks-failed'] }, paused: true }), routine('r3', 'When asked', { trigger: { kind: 'webhook' } })],
  routineNext: { r1: '2026-12-16T08:00:00.000Z', r2: null, r3: null }, nextAt: '2026-12-16T08:00:00.000Z', lastRun: run('x1', 'r1') });
const vera = view('b', 'Vera', { title: 'Reviewer', engine: { engine: 'codex', model: 'gpt-x' }, folder: { kind: 'project', directory: 'c:/work/app/' }, state: 'running', doing: { routineId: 'r9', routine: 'Review new pull requests' }, learning: { on: true, pending: 2, offers: [] },
  routines: [routine('r9', 'Review new pull requests')], routineNext: { r9: '2026-12-15T08:00:00.000Z' }, lastRun: run('x2', 'r9', { result: 'failed', note: 'The bot’s reply ended with an error.', endedAt: '2026-12-14T11:00:00.000Z' }) });
const quill = view('c', 'Quill', { engine: { engine: 'gemini', model: '' }, folder: { kind: 'project', directory: 'D:\\Sites\\Academy' }, paused: true, state: 'paused', routines: [routine('r5', 'Draft notes', { target: 'task' })] });
const solo = view('d', 'Solo', { folder: { kind: 'own' } });
const bots = [scout, vera, quill, solo]; const teams = botTeams(bots);
const draw = (change: Partial<BotTeamsViewProps> = {}) => renderToStaticMarkup(<BotTeamsView teams={teams} team={teams[1]} bot={null} data={{ bots, pausedAll: false }} learned={{}} runs={{}} tab="about" panelOpen={false} busy={false} started={null} local="UTC" agentName={(engine) => engine.engine === 'codex' ? 'Codex' : engine.engine === 'gemini' ? 'Gemini CLI' : 'Claude Code'} actions={actions} {...change} />);
const part = (html: string, start: string, end: string) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));

describe('the Bots page’s teams', () => {
  it('lists a team for each project in the rail, named with its bots, its bots at work and its lessons waiting, and marks the one shown', () => {
    const rail = part(draw(), '<nav class="bot-rail"', '</nav>');
    expect(rail).toContain('aria-label="Teams, one for each project"'); expect(rail).toContain('<h2>Teams</h2>');
    // After the teams, Add a team (section 21): a dashed mark, and its own name.
    expect(rail.match(/aria-label="[^"]*"/g)).toEqual(['aria-label="Teams, one for each project"', 'aria-label="Academy, 1 bot"', 'aria-label="App, 2 bots, 1 working, 2 lessons waiting for approval"', 'aria-label="Not in a project, 1 bot"', 'aria-label="Add a team"']);
    expect(rail).toContain('class="bot-rail-team add" data-team-add="true" aria-label="Add a team"');
    // The two spellings of one folder are one team; its folder is in the tooltip, and its count is the shared part.
    expect(rail).toContain('data-team="project:c:/work/app" aria-current="true" aria-label="App, 2 bots, 1 working, 2 lessons waiting for approval" title="App, 2 bots, 1 working, 2 lessons waiting for approval. C:\\Work\\App"');
    expect(rail).toContain('<span class="bot-rail-mark" aria-hidden="true">A</span><span class="bot-rail-name">App</span><span class="bot-rail-count" aria-hidden="true"><span class="ui-count waiting">2</span></span>');
    expect(rail.match(/aria-current/g)).toHaveLength(1); expect(rail.match(/ui-count/g)).toHaveLength(1);
  });
  it('lists the team’s overview, then each bot by name, title and what it is doing, in words as well as by its dot', () => {
    const roster = part(draw(), '<nav class="bot-roster"', '</nav>');
    expect(roster).toContain('aria-label="The App team"'); expect(roster).toContain('<h2 title="C:\\Work\\App">App</h2><p>2 bots, 1 working, 2 lessons waiting for approval</p>');
    // Team actions in its heading, and Add a bot at its foot (section 21).
    expect(roster.match(/<button[^>]*aria-label="([^"]*)"/g)?.map((button) => /aria-label="([^"]*)"/.exec(button)![1])).toEqual(['Team actions', 'Team room, 2 bots, 1 working, 2 lessons waiting for approval', 'Scout, Team lead, Ready', 'Vera, Reviewer, Working on Review new pull requests', 'Add a bot']);
    expect(roster).toContain('data-member="team" aria-current="true"'); expect(roster).toContain('<b>Team room</b><span class="bot-member-doing">Everyone, in one conversation</span>'); expect(roster).toContain('<span class="bot-member-short">Room</span>');
    // Its own colour, its title beside its name, the words of its state, and the short name a narrow roster keeps.
    expect(roster).toContain('<span class="bot-avatar bot-tone-0" style="width:40px;height:40px" aria-hidden="true">V</span><i class="bot-dot working"></i>');
    expect(roster).toContain('<span class="bot-member-name"><b>Vera</b><span>Reviewer</span></span><span class="bot-member-doing working">Working on Review new pull requests</span></span><span class="bot-member-short">Vera</span>');
    // One word of its state under its short name, for the roster too narrow for the sentence: never the dot's colour alone.
    expect(roster).toContain('<span class="bot-member-short">Vera</span><span class="bot-member-state working">Working</span>'); expect(roster).toContain('<span class="bot-member-short">Scout</span><span class="bot-member-state idle">Ready</span>');
    // Ready has no dot: the word says it.
    expect(roster).toContain('aria-hidden="true">S</span></span><span class="bot-member-who">'); expect(roster).toContain('<span class="bot-member-doing idle">Ready</span>');
    expect(part(draw({ bot: vera }), '<nav class="bot-roster"', '</nav>')).toContain('data-member="b" aria-current="true"');
    // The one switch says so for every bot.
    const all = bots.map((item) => ({ ...item, state: 'paused' }) as BotView); const paused = part(draw({ teams: botTeams(all), team: botTeams(all)[1], data: { bots: all, pausedAll: true } }), '<nav class="bot-roster"', '</nav>');
    expect(paused).toContain('<p>Every bot is paused</p>'); expect(paused).toContain('aria-label="Scout, Team lead, Paused with every bot"');
  });
  it('shows a team’s room in the middle, with its three lists in the page for when the details are not beside it', () => {
    const html = draw({ learned: { b: { on: true, items: [lesson('l1', { routine: 'Review new pull requests', text: 'Name the pull request.\nA skipped run is not a failure.' })] } }, how: <p>How this works</p> });
    const main = part(html, '<section class="bot-main"', '</section><button type="button" class="bot-scrim"');
    // Stage 4 (section 23): the middle is the Team room; the overview's lists stay beside it, and in the room's own scroll where they are not.
    expect(main).toContain('<h2 tabindex="-1" data-bot-fallback="true">Team room</h2>'); expect(main).toContain('<span class="bot-asks-lead">Ask the team</span>');
    expect(main).toContain('<div class="bot-narrow bot-team-inline"><div class="bot-team-secs">'); expect(main).toContain('<p>How this works</p>');
    // No Details button for a team, and the panel never lies over the page for it.
    expect(main).not.toContain('data-bot-details'); expect(draw({ panelOpen: true })).toContain('<div class="bot-teams">');
    const desk = html.slice(html.indexOf('<aside class="bot-desk"'));
    expect(desk).toContain('aria-label="About this team"'); expect(desk).toContain('<h2 tabindex="-1" data-bot-fallback="true">App</h2><p>2 bots in this team</p>'); expect(desk).not.toContain('role="tablist"');
    for (const where of [main, desk]) { expect(where).toContain('<h4>Needs you</h4>'); expect(where).toContain('<h4>Coming up</h4>'); expect(where).toContain('<h4>Latest work</h4>'); expect(where).toContain('Vera wants to keep these 2 lessons'); }
    expect(draw({ team: teams[2] })).toContain('This bot works in a folder of its own, with its own memory.');
  });
  it('shows a bot in the middle as its conversation: its intro (job, three facts, questions for its role, Run now) leading its chat and the message box; no Open chat', () => {
    const html = draw({ bot: scout, learned: { a: { on: true, items: [lesson('l1', { status: 'saved' }), lesson('l2', { status: 'saved' }), lesson('l3', { status: 'undone' })] } } });
    const main = part(html, '<section class="bot-main"', '</section><button type="button" class="bot-scrim"');
    expect(main).toContain('<section class="bot-main" aria-label="Scout">'); expect(main).toContain('<h2 tabindex="-1" data-bot-fallback="true">Scout</h2><p>Team lead. Ready</p>');
    // Its title beside its name, and no line of its instructions (they are its job, under About); only a bot with none is told where to write them.
    expect(main).toContain('<h3>Scout, Team lead</h3></div></div>'); expect(main).not.toContain('You lead this team.');
    expect(draw({ team: teams[2], bot: solo })).toContain('<h3>Solo</h3><p>No job written yet. <button type="button" class="quiet-button small">Write its job under About</button></p>');
    expect(main.match(/<span class="bot-fact-label">[^<]*<\/span><span class="bot-fact-value">[^<]*/g)).toEqual(['<span class="bot-fact-label">Routines</span><span class="bot-fact-value">2 routines', '<span class="bot-fact-label">Work</span><span class="bot-fact-value">Morning check', '<span class="bot-fact-label">Memory</span><span class="bot-fact-value">2 lessons, 1 skill']);
    // The chat is on this page now (docs/bots.md, section 22): no Open chat; the intro leads the conversation, in the same scroll, above the message box.
    expect(main).not.toContain('Open chat'); expect(main).not.toContain('opens as a channel');
    expect(main.indexOf('class="chat-thread"')).toBeLessThan(main.indexOf('class="bot-col bot-lead"')); expect(main.indexOf('class="bot-col bot-lead"')).toBeLessThan(main.indexOf('class="chat-composer"'));
    expect(main).toContain('<textarea rows="1" placeholder="Message Scout (Enter to send, Shift+Enter for a new line)" aria-label="Message to Scout"');
    // Questions for its role (a bot with none is a Teammate), each a button; nothing a channel has that a bot's chat has not (Add agents, side question, permissions).
    expect(main).toContain('<div class="bot-asks" role="group" aria-label="Ask Scout"><span class="bot-asks-lead">Ask Scout</span><button type="button" class="button secondary small">What can you do?</button><button type="button" class="button secondary small">What are you working on?</button></div>');
    for (const channel of ['Add agents', 'Side question', 'aria-label="Permissions"']) expect(main, channel).not.toContain(channel);
    expect(main.match(/aria-label="Run now, [^"]*"/g)).toEqual(['aria-label="Run now, Morning check"', 'aria-label="Run now, Watch for failing checks"', 'aria-label="Run now, When asked"']);
    // Stop only while it works; Pause and Details as before.
    expect(main).not.toContain('>Stop</button>'); expect(part(draw({ bot: vera }), '<header class="bot-main-head"', '</header>')).toContain('<button type="button" class="button danger" title="Stop what it is doing now"><svg');
    expect(main).toMatch(/<button type="button" class="button secondary" title="[^"]*">.*Pause<\/button><button type="button" class="quiet-button bot-narrow" data-bot-details="true" aria-expanded="false">Details<\/button>/);
    // Under details laid over the page, the rail, the roster and the middle are inert: Tab cannot reach what the scrim covers. Not for a team, whose details never lie over it.
    expect(under(true)).toEqual({ inert: '' }); expect(under(false)).toEqual({}); expect(html).not.toContain('inert');
    const covered = draw({ bot: scout, panelOpen: true }); expect(covered.match(/<(nav|section|aside)[^>]*inert=""/g)?.map((tag) => /class="([^"]*)"/.exec(tag)![1])).toEqual(['bot-rail', 'bot-roster', 'bot-main']); expect(draw({ panelOpen: true })).not.toContain('inert');
    // The details lie over a narrow page only once opened, for a bot.
    expect(draw({ bot: scout, panelOpen: true })).toContain('<div class="bot-teams panel-open">'); expect(draw({ bot: scout, panelOpen: true })).toContain('aria-expanded="true">Details');
    expect(html).toContain('<button type="button" class="bot-scrim" aria-label="Close details" tabindex="-1"></button>');
  });
  it('says plainly that a Gemini CLI bot has no chat, and what Pause and the one switch hold', () => {
    const gemini = draw({ team: teams[0], bot: quill });
    expect(gemini).not.toContain('Open chat'); expect(gemini).toContain('Quill has no chat: Trace runs no chat for a Gemini CLI bot. It works through its routines, each as a task in a new channel.'); expect(gemini).not.toContain('<textarea');
    expect(gemini).toContain(PAUSED_NOTE); expect(gemini).toContain('Resume</button>'); expect(gemini).toContain('<p>Paused</p>');
    const all = draw({ bot: scout, data: { bots, pausedAll: true } });
    expect(all).toContain(PAUSED_ALL_RUN); expect(all).not.toContain(PAUSED_NOTE); expect(all).toMatch(/aria-label="Run now, Morning check" disabled="" title="Every bot is paused: resume them to run"/);
    // After Run now: a word in a status region.
    expect(draw({ bot: scout, started: { routineId: 'r1', text: 'Started. Its result will be under Work.' } })).toContain('role="status">Started. Its result will be under Work.</p>');
  });
  it('keeps a busy control focusable instead of disabling it, so the keyboard keeps its place', () => {
    expect(whileBusy(true)).toEqual({ 'aria-disabled': true }); expect(whileBusy(false)).toEqual({});
    const busy = part(draw({ bot: scout, busy: true }), '<header class="bot-main-head"', '</header>');
    expect(busy).toContain('aria-disabled="true"'); expect(busy).not.toContain('disabled=""');
  });
  it('moves through the roster with Alt and the arrow keys, round the end', () => {
    const order = [TEAM_OVERVIEW, 'a', 'b'];
    expect(memberAfter(order, TEAM_OVERVIEW, 'ArrowDown')).toBe('a'); expect(memberAfter(order, 'b', 'ArrowDown')).toBe(TEAM_OVERVIEW); expect(memberAfter(order, TEAM_OVERVIEW, 'ArrowUp')).toBe('b'); expect(memberAfter(order, 'a', 'ArrowUp')).toBe(TEAM_OVERVIEW);
    expect(memberAfter(order, 'a', 'Enter')).toBeNull(); expect(memberAfter([], 'a', 'ArrowDown')).toBeNull(); expect(memberAfter(order, 'gone', 'ArrowDown')).toBe('a');
  });
  it('leaves Alt with an arrow to a field the person is typing in', () => {
    const on = (selector: string | null) => ({ closest: (wanted: string) => selector && wanted.split(', ').includes(selector) ? {} : null });
    for (const field of ['input', 'textarea', 'select', '[contenteditable="true"]']) expect(inField(on(field)), field).toBe(true);
    expect(inField(on('button'))).toBe(false); expect(inField(on(null))).toBe(false); expect(inField(null)).toBe(false);
  });
  it('says a bot’s three facts', () => {
    const facts = botFacts(scout, undefined, 'UTC');
    expect(facts.map((fact) => [fact.tab, fact.value])).toEqual([['routines', '2 routines'], ['work', 'Morning check'], ['memory', '1 skill']]);
    expect(facts[0].detail).toMatch(/^Next: Morning check\. /); expect(facts[1].detail).toMatch(/^Done\. /); expect(facts[2].detail).toBe('Lessons that came from GitHub, another program or a Daily standup wait for your approval.');
    expect(botFacts(view('e', 'E', { learning: { on: true, pending: 0, offers: [{ routineId: 'r', routine: 'Check', skill: { name: 'Check', description: '', instructions: 'Do.' } }] } }), undefined, 'UTC')[2].detail).toBe('A skill is offered for you to review.');
    expect(botFacts(vera, undefined, 'UTC')[2].detail).toBe('2 lessons are waiting for your approval.'); expect(botFacts(view('e', 'E', { learning: { on: true, pending: 1, offers: [] } }), undefined, 'UTC')[2].detail).toBe('One lesson is waiting for your approval.');
    const none = botFacts(view('e', 'E', { learning: { on: false, pending: 0, offers: [] } }), { on: false, items: [] }, 'UTC');
    expect(none.map((fact) => fact.value)).toEqual(['None yet', 'Nothing yet', 'No lessons, no skills']); expect(none[0].detail).toBe('Routines are jobs it does without being asked.'); expect(none[2].detail).toBe('Learning from runs is off.');
    // A routine an event starts has no next time: its trigger is said instead.
    expect(botFacts(view('e', 'E', { routines: [routine('r', 'On a push', { trigger: { kind: 'webhook' } })] }), undefined, 'UTC')[0].detail).toBe('Next: On a push. When another program asks (webhook)');
  });
});

describe('the details beside a bot', () => {
  const learned: BotLearningView = { on: true, items: [
    lesson('p1', { text: 'Name the pull request that started the run.\nA skipped nightly run is not a failure.\nQuote the failing line.' }), lesson('s1', { status: 'saved', text: 'Wait for CI before reporting.' }), lesson('u1', { status: 'undone', text: 'An undone one.' }),
    lesson('skill:r1', { kind: 'skill', status: 'offered', skill: { name: 'Morning check', description: 'How Scout does it', instructions: 'Check.' }, text: 'Check.' }), lesson('k1', { kind: 'skill', status: 'saved', skill: { name: 'Read check results', description: '', instructions: 'Steps.' }, text: 'Steps.' }) ] };
  const runs = [run('x3', 'r1', { result: 'running', note: '', startedAt: '2026-12-15T08:00:00.000Z', trigger: 'schedule, catching up 2026-12-07 13:00 UTC' }), run('x1', 'r1', { summary: '\nTwo pull requests are open.\nAll checks pass.' }), run('x0', 'gone', { result: 'failed', note: 'No reply within 30 minutes.' })];
  const desk = (tab: BotTab, change: Partial<Parameters<typeof BotDesk>[0]> = {}) => renderToStaticMarkup(<BotDesk bot={{ ...scout, learning: { on: true, pending: 1, offers: [] } } as BotView} team={teams[1]} data={{ bots, pausedAll: false }} learned={learned} runs={runs} tab={tab} busy={false} started={null} local="UTC" agentName={() => 'Claude Code'} actions={actions} {...change} />);
  const panel = (html: string, id: BotTab) => part(html, `<section class="bot-panel" role="tabpanel" id="bot-panel-${id}"`, '</section>');

  it('shows the team’s file review choice only for its current lead', () => {
    const lead: BotView = { ...scout, lead: true };
    const team = { ...teams[1], lead: lead.id, fileReviewer: lead.id };
    expect(desk('about', { bot: lead, team })).toMatch(/<label class="ui-check"><input type="checkbox" checked=""\/>Let Scout decide verified file requests/);
    expect(desk('about', { bot: lead, team })).toContain('Let Scout review read-only Git checks');
    expect(desk('about', { bot: lead, team: { ...team, fileReviewer: undefined } })).not.toContain('read-only Git checks');
    expect(desk('about', { bot: lead, team: { ...team, fileReviewer: undefined } })).toContain('<input type="checkbox"/>Let Scout decide');
    expect(desk('about', { bot: vera, team })).not.toContain('decide verified file requests');
  });

  it('follows the ARIA tabs pattern: one tab in the Tab order, each naming its panel, the others’ panels hidden', () => {
    const html = desk('routines');
    expect(html).toContain('<aside class="bot-desk" aria-label="About Scout">'); expect(html).toContain('<div class="bot-tabs" role="tablist" aria-label="Scout">');
    expect(html.match(/<button type="button" role="tab"[^>]*>/g)).toEqual([
      '<button type="button" role="tab" id="bot-tab-about" aria-selected="false" aria-controls="bot-panel-about" tabindex="-1">', '<button type="button" role="tab" id="bot-tab-routines" aria-selected="true" aria-controls="bot-panel-routines" tabindex="0">',
      '<button type="button" role="tab" id="bot-tab-memory" aria-selected="false" aria-controls="bot-panel-memory" tabindex="-1">', '<button type="button" role="tab" id="bot-tab-work" aria-selected="false" aria-controls="bot-panel-work" tabindex="-1">']);
    expect(html.match(/<section class="bot-panel" role="tabpanel"[^>]*>/g)).toEqual([
      '<section class="bot-panel" role="tabpanel" id="bot-panel-about" aria-labelledby="bot-tab-about" hidden="">', '<section class="bot-panel" role="tabpanel" id="bot-panel-routines" aria-labelledby="bot-tab-routines">',
      '<section class="bot-panel" role="tabpanel" id="bot-panel-memory" aria-labelledby="bot-tab-memory" hidden="">', '<section class="bot-panel" role="tabpanel" id="bot-panel-work" aria-labelledby="bot-tab-work" hidden="">']);
    // Memory's count says what it counts; every part is drawn, so a wide panel can show all four under their headings.
    expect(html).toContain('Memory<span class="ui-count waiting" aria-label="1 waiting for you">1</span></button>');
    // A skill offered counts with the lessons that wait.
    expect(desk('about', { bot: { ...scout, learning: { on: true, pending: 1, offers: [{ routineId: 'r1', routine: 'Morning check', skill: { name: 'Morning check', description: '', instructions: 'Check.' } }] } } as BotView })).toContain('Memory<span class="ui-count waiting" aria-label="2 waiting for you">2</span></button>'); for (const heading of ['<h3>About</h3>', '<h3>Routines</h3>', '<h3>Work</h3>']) expect(html).toContain(heading);
    expect(html).toContain('<h2 tabindex="-1" data-bot-fallback="true">Scout</h2><p>Team lead. Wants to keep a lesson</p>'); expect(html).toContain('aria-label="Close details"');
  });
  it('moves between tabs with the arrow keys, Home and End, round the end', () => {
    expect(tabAfter('about', 'ArrowRight')).toBe('routines'); expect(tabAfter('work', 'ArrowRight')).toBe('about'); expect(tabAfter('about', 'ArrowLeft')).toBe('work'); expect(tabAfter('memory', 'ArrowLeft')).toBe('routines');
    expect(tabAfter('memory', 'Home')).toBe('about'); expect(tabAfter('about', 'End')).toBe('work'); expect(tabAfter('about', 'ArrowDown')).toBeNull(); expect(tabAfter('about', 'a')).toBeNull();
  });
  it('shows About: its job with Edit, how it runs with both permission levels and All settings, and its skills to read', () => {
    const about = panel(desk('about'), 'about');
    expect(about).toContain('<h4>Its job</h4><button type="button" id="bot-job-edit" class="button secondary small" aria-label="Edit its job">Edit</button>'); expect(about).toContain('<div class="bot-brief">\nYou lead this team.\nKeep it short.</div>');
    expect(about).toMatch(/<h4>How it runs<\/h4><button type="button" class="button secondary small"><svg[^>]*>.*<\/svg>All settings<\/button>/);
    expect(about).toContain('<dt>Name</dt><dd>Scout<small>Team lead</small></dd><dt>Agent</dt><dd>Claude Code</dd><dt>Model</dt><dd>The agent’s default</dd><dt>Works in</dt><dd>C:\\Work\\App</dd><dt>Permissions</dt><dd>Its chat: Ask<small>Its routines: Ask</small></dd><dt>Limits</dt><dd>24 runs a day, 30 minutes each<small>');
    expect(about).toContain('<h4>Skills</h4></div><ul class="bot-list"><li class="bot-item"><span class="bot-item-head"><strong>Read check results</strong></span><span class="bot-item-sub">Find the first step that failed</span></li></ul>');
    // Its place in the team and Remove (section 21): Remove asks only once pressed, so no field is drawn before.
    expect(about).toContain('<h4>In the team</h4>'); expect(about).toContain('<dt>Role</dt><dd>Teammate<small>The App team has no lead yet. The lead answers what you ask in the team room, or hands it to the right bot.</small></dd>'); expect(about).toContain('>Make it the team lead</button>');
    expect(about).toContain('<button type="button" id="bot-remove" class="quiet-button small">Remove Scout from the team</button>');
    for (const later of ['Write a skill', '<input', '<select', 'Copy to a team']) expect(about, later).not.toContain(later);
    // Being rewritten: a labelled field, Cancel and Save, and no Edit.
    const editing = panel(desk('about', { jobDraft: 'Lead the team.' }), 'about');
    expect(editing).toContain('<label class="ui-field">What should Scout do, in your own words?<textarea id="bot-job" rows="6" maxLength="20000">Lead the team.</textarea></label>'); expect(editing).toContain('>Cancel</button><button class="button primary small">Save</button>'); expect(editing).not.toContain('bot-job-edit');
    const own = panel(desk('about', { team: teams[2], bot: view('d', 'Solo', { folder: { kind: 'own' }, permissions: 'full', routineLevel: 'edits', budgets: { runsPerDay: 1, minutesPerRun: 1 }, engine: { engine: 'codex', model: 'gpt-x' }, discord: { on: true, full: false, handoffs: false, channel: 'solo', note: null, talk: true, level: 'ask', minutes: 15 }, handoff: { acceptsFrom: ['a'], instruction: '', target: 'chat', paused: false, routineId: 'h' } } as Partial<BotView>) }), 'about');
    expect(own).toContain('No job written yet. Edit says what Solo should do.'); expect(own).toContain('<dd>Its own folder, with its own memory</dd>'); expect(own).toContain('<dd>gpt-x</dd>'); expect(own).toContain('Its chat: Full access<small>Its routines: Allow edits</small>'); expect(own).toContain('1 run a day, 1 minute each');
    expect(own).toContain('Posts to Discord in #solo; you can write to it there.'); expect(own).toContain('Takes jobs from Scout.'); expect(own).toContain('No skills yet.');
    // Not in a project: no role or lead; Copy to a team, and Remove without "from the team".
    expect(own).toContain('<h4>Not in a project</h4>'); expect(own).toMatch(/<button type="button" class="button secondary small"><svg[^>]*>.*?<\/svg>Copy to a team<\/button>/); expect(own).toContain('>Remove Solo</button>'); expect(own).not.toContain('team lead');
  });
  it('shows Routines: each with its switch, when it runs in words, its last result, Run now, Edit and Delete, and Add a routine', () => {
    const routines = panel(desk('routines', { started: { routineId: 'r1', text: 'Started. Its result will be under Work.' } }), 'routines');
    expect(routines).toMatch(/<h4>Jobs it does without being asked<\/h4><button type="button" class="button secondary small"><svg[^>]*>.*?<\/svg>Add a routine<\/button>/);
    expect(routines.match(/<button type="button" role="switch"[^>]*>/g)).toEqual(['<button type="button" role="switch" class="ui-switch small" aria-checked="true" aria-label="Morning check, runs without being asked">', '<button type="button" role="switch" class="ui-switch small" aria-checked="false" aria-label="Watch for failing checks, runs without being asked">', '<button type="button" role="switch" class="ui-switch small" aria-checked="true" aria-label="When asked, runs without being asked">']);
    expect(routines).toContain('<span class="bot-item-sub">Weekdays at 08:00 · in its chat</span><span class="bot-item-sub">Next: '); expect(routines).toContain('GitHub o/r: checks fail on a pull request · in its chat · off'); expect(routines).toContain('When another program asks (webhook) · in its chat');
    // Its last result from the bot's runs: the run under way for the first, none yet for the others.
    expect(routines).toMatch(/<span class="bot-item-sub">Last run [^<]*: Running\.<\/span>/); expect(routines.match(/Not run yet\./g)).toHaveLength(2);
    expect(routines.match(/aria-label="(Run now, |Edit |Delete routine |New secret for )[^"]*"/g)).toEqual(['aria-label="Run now, Morning check"', 'aria-label="Edit Morning check"', 'aria-label="Delete routine Morning check"', 'aria-label="Run now, Watch for failing checks"', 'aria-label="Edit Watch for failing checks"', 'aria-label="Delete routine Watch for failing checks"',
      'aria-label="Run now, When asked"', 'aria-label="Edit When asked"', 'aria-label="New secret for When asked"', 'aria-label="Delete routine When asked"']);
    expect(routines).toContain('<span class="bot-item-sub" role="status">Started. Its result will be under Work.</span>');
    expect(lastRunWords(undefined, 'r1')).toBe(''); expect(lastRunWords([], 'r1')).toBe('Not run yet.'); expect(lastRunWords([run('q', 'r1', { result: 'queued' })], 'r1')).toBe('Not run yet.'); expect(lastRunWords(runs, 'gone')).toMatch(/^Last run .*: Failed\.$/);
    const none = panel(desk('routines', { bot: view('d', 'Solo', { paused: true, state: 'paused' }) }), 'routines');
    expect(none).toContain('No routines yet. A routine runs it on a schedule or when something happens on GitHub.'); expect(none).toContain(PAUSED_NOTE);
    const problems = panel(desk('routines', { bot: { ...scout, runnerProblem: { r1: 'its folder is gone' }, secretLost: ['r3'] } as BotView, data: { bots, pausedAll: true } }), 'routines');
    expect(problems).toContain('Won’t run while Trace is closed: its folder is gone'); expect(problems).toContain('make a new secret.'); expect(problems).toContain(PAUSED_ALL_RUN); expect(problems).toMatch(/aria-label="Run now, Morning check" disabled=""/);
  });
  it('shows Memory: a run’s waiting lessons together with Approve and Dismiss, lessons in effect with Undo, and skills offered or learned', () => {
    const memory = panel(desk('memory'), 'memory');
    // One waiting item of three lines: one card, one Approve.
    expect(memory).toContain('<strong>Scout wants to keep these 3 lessons</strong></p><ul class="bot-item-body"><li>Name the pull request that started the run.</li><li>A skipped nightly run is not a failure.</li><li>Quote the failing line.</li></ul><p class="bot-item-sub">From Morning check, ');
    expect(memory.match(/class="bot-ask"/g)).toHaveLength(1); expect(memory).toContain('aria-label="Approve these 3 lessons from Morning check">Approve</button>'); expect(memory).toContain('aria-label="Dismiss these 3 lessons from Morning check">Dismiss</button>');
    expect(memory).toMatch(/<li class="bot-item" data-learned="[^"]+"><details class="learned-row"><summary><span>Wait for CI before reporting\.<\/span><\/summary><div class="learned-body"><p class="learned-from">From Morning check, /); expect(memory).toContain('1 lesson, learned ');
    // What waits is above the lessons in effect, and in no fold.
    const folded = memory.indexOf('class="learned-parts"'); for (const first of ['>Skills it offers<', '>Review skill<', 'Quote the failing line.']) { expect(memory.indexOf(first)).toBeGreaterThan(-1); expect(memory.indexOf(first)).toBeLessThan(folded); }
    expect(memory).toContain('aria-label="Undo the lesson from Morning check">Undo</button>');
    // One that was undone is not in effect: it stays in All settings' list only.
    expect(memory).not.toContain('An undone one.'); expect(memory).not.toContain('Forget');
    expect(memory).toContain('<h4>Skills from its runs</h4>'); expect(memory).toContain('<strong>Save how Scout does “Morning check” as a skill?</strong>'); expect(memory).toContain('aria-label="Review skill from Morning check">Review skill</button>'); expect(memory).toContain('aria-label="Dismiss the skill from Morning check">Dismiss</button>');
    expect(memory).toContain('<strong>Read check results</strong>'); expect(memory).toContain('aria-label="Undo the skill Read check results">Undo</button>');
    expect(panel(desk('memory', { learned: undefined }), 'memory')).toContain('Reading what Scout learned…');
    expect(panel(desk('memory', { learned: { on: true, items: [] } }), 'memory')).toContain('No lessons yet. A run may end with up to 3 lessons. Those that came from GitHub, another program or a Daily standup wait here for you first.');
    expect(panel(desk('memory', { learned: { on: false, items: [] } }), 'memory')).toContain('Learning from runs is off. Turn it on in All settings, under What Scout learned.');
    // One line: said as one lesson.
    expect(panel(desk('memory', { learned: { on: true, items: [lesson('p2')] } }), 'memory')).toContain('<strong>Scout wants to keep this lesson</strong></p><p class="bot-item-body">Wait for CI.</p>');
  });
  it('shows Work: each run with what it was, how it ended as a word, what it said and when, and All runs', () => {
    const work = panel(desk('work'), 'work');
    expect(work).toContain('<h4>What it has done</h4><button type="button" class="button secondary small">All runs</button>');
    expect(work.match(/<strong>[^<]*<\/strong><span class="ui-badge [a-z]*">[^<]*<\/span>/g)).toEqual(['<strong>Morning check</strong><span class="ui-badge accent">Running</span>', '<strong>Morning check</strong><span class="ui-badge success">Done</span>', '<strong>A deleted routine</strong><span class="ui-badge danger">Failed</span>']);
    expect(work).toContain('<span class="bot-item-sub bot-clamp">Two pull requests are open.</span>'); expect(work).toContain('<span class="bot-item-sub bot-clamp error-message">No reply within 30 minutes.</span>');
    // A late run's time is recorded in UTC by the host: here it is said in this computer's own time, like every other.
    expect(work).not.toContain('UTC'); expect(work).toContain(` · schedule, catching up ${when('2026-12-07T13:00:00.000Z')}</span>`);
    expect(firedWords('schedule, catching up 2026-12-07 13:00 UTC')).toBe(`schedule, catching up ${when('2026-12-07T13:00:00.000Z')}`); expect(firedWords('schedule')).toBe('schedule'); expect(firedWords('run by hand')).toBe('run by hand'); expect(firedWords('catching up 2026-99-99 99:99 UTC')).toBe('catching up 2026-99-99 99:99 UTC');
    const sheet = renderToStaticMarkup(<RunsList bot={scout} runs={runs} busy={false} pausedAll={false} onClose={() => {}} onRunAgain={() => {}} onOpenChat={() => {}} />);
    expect(sheet).not.toContain('UTC'); expect(sheet).toContain(`schedule, catching up ${when('2026-12-07T13:00:00.000Z')}`);
    expect(panel(desk('work', { runs: undefined }), 'work')).toContain('Reading Scout’s runs…'); expect(panel(desk('work', { runs: [] }), 'work')).toContain('No work yet. Each run of a routine is listed here.');
    const many = panel(desk('work', { runs: Array.from({ length: 31 }, (_item, index) => run(`m${index}`, 'r1')) }), 'work');
    expect(many.match(/<li class="bot-item">/g)).toHaveLength(30); expect(many).toContain('The newest 30 of 31. All runs lists the rest.');
  });
});

describe('the details beside a team', () => {
  it('lists what comes next, the timed routines first by their time, and leaves out a routine that is switched off', () => {
    expect(comingUp([scout, vera, quill]).map((item) => [item.bot.name, item.routine.name, item.at])).toEqual([['Vera', 'Review new pull requests', '2026-12-15T08:00:00.000Z'], ['Scout', 'Morning check', '2026-12-16T08:00:00.000Z'], ['Scout', 'When asked', null], ['Quill', 'Draft notes', null]]);
    expect(latestWork([scout, vera, quill]).map((item) => [item.bot.name, item.run.id])).toEqual([['Vera', 'x2'], ['Scout', 'x1']]);
  });
  it('draws Needs you, Coming up and Latest work, each row a way to that bot’s part', () => {
    const html = renderToStaticMarkup(<TeamSections team={botTeams([scout, vera, quill].map((item) => ({ ...item, folder: scout.folder }) as BotView))[0]} pausedAll={false} learned={{}} busy={false} local="UTC" actions={actions} />);
    // Until a bot's waiting lessons are read, the page says it is reading them.
    expect(html).toContain('<h4>Needs you</h4></div><p class="bot-none">Reading what Vera wants to keep…</p>');
    expect(html.match(/<strong>[^<]*<\/strong>/g)).toEqual(['<strong>Review new pull requests</strong>', '<strong>Morning check</strong>', '<strong>When asked</strong>', '<strong>Draft notes</strong>', '<strong>Review new pull requests</strong>', '<strong>Morning check</strong>']);
    expect(html).toContain('<strong>Draft notes</strong><span class="ui-badge neutral">Paused</span></span><span class="bot-item-sub">Quill. Weekdays at 08:00</span>'); expect(html).toContain('<span class="bot-item-sub">Scout. When another program asks (webhook)</span>');
    expect(html).toContain('<strong>Review new pull requests</strong><span class="ui-badge danger">Failed</span></span><span class="bot-item-sub">The bot’s reply ended with an error.</span><span class="bot-item-sub">Vera. ');
    const empty = renderToStaticMarkup(<TeamSections team={botTeams([solo])[0]} pausedAll={false} learned={{}} busy={false} local="UTC" actions={actions} />);
    expect(empty).toContain('Nothing is waiting for you. A bot asks here before it keeps a lesson that came from GitHub, another program or a Daily standup, or saves a skill.'); expect(empty).toContain('No routines yet. A routine is a job a bot does without being asked.'); expect(empty).toContain('No work yet. Each bot’s last run is listed here.');
  });
});

describe('what needs the person, before any bot’s tab is opened', () => {
  const offer = { routineId: 'r1', routine: 'Morning check', skill: { name: 'Morning check', description: 'How Scout does it', instructions: 'Check.' } };
  const offering = { ...scout, learning: { on: true, pending: 0, offers: [offer] } } as BotView;
  const broken = { ...vera, state: 'idle', doing: undefined, learning: { on: true, pending: 0, offers: [] }, discord: { on: false, full: false, handoffs: false, channel: null, note: 'Its channel was deleted in Discord.', talk: true, level: 'ask', minutes: 15 } } as BotView;
  const lost = view('f', 'Hook', { paused: true, state: 'paused', secretLost: ['r7'], routines: [routine('r7', 'On a push', { trigger: { kind: 'webhook' } })] });
  const all = [offering, broken, lost]; const team = botTeams(all)[0];
  it('counts a skill offered and a bot with something wrong in the rail and the roster, and says each in words', () => {
    const html = renderToStaticMarkup(<BotTeamsView teams={botTeams(all)} team={team} bot={null} data={{ bots: all, pausedAll: false }} learned={{}} runs={{}} tab="about" panelOpen={false} busy={false} started={null} local="UTC" agentName={() => 'Claude Code'} actions={actions} />);
    expect(html).toContain('aria-label="App, 3 bots, 1 skill to review, 2 bots need you"'); expect(html).toContain('<span class="bot-rail-count" aria-hidden="true"><span class="ui-count waiting">3</span></span>');
    expect(html).toContain('aria-label="Scout, Team lead, Wants to save a skill"'); expect(html).toContain('aria-label="Vera, Reviewer, Post to Discord was turned off"'); expect(html).toContain('aria-label="Hook, Paused. A routine needs a new secret"');
    expect(html).toContain('<span class="bot-member-short">Hook</span><span class="bot-member-state needs">Needs you</span>'); expect(html).toContain('<i class="bot-dot needs"></i>');
    expect(html).toContain('<span class="ui-count waiting" aria-hidden="true">3</span>');
  });
  it('lists each under the team’s Needs you: the offer with Review skill, a problem as a way to the bot', () => {
    const reviewed: unknown[] = []; const went: unknown[] = [];
    const html = renderToStaticMarkup(<TeamSections team={team} pausedAll={false} learned={{}} busy={false} local="UTC" actions={{ ...actions, review: (bot, item) => reviewed.push([bot.name, item.routine]), go: (member, tab) => went.push([member, tab]) }} />);
    expect(html).toContain('<strong>Save how Scout does “Morning check” as a skill?</strong>'); expect(html).toContain('aria-label="Review skill from Morning check, Scout">Review skill</button>');
    expect(html).toContain('<strong>Vera needs you</strong></span><span class="bot-item-sub">Post to Discord was turned off.</span>'); expect(html).toContain('<strong>Hook needs you</strong></span><span class="bot-item-sub">A routine needs a new secret.</span>');
    expect(html).not.toContain('Nothing is waiting for you');
  });
  it('keeps each whole note where it was, in the bot’s details', () => {
    const about = renderToStaticMarkup(<BotDesk bot={broken} team={botTeams(all)[0]} data={{ bots: all, pausedAll: false }} learned={{ on: true, items: [] }} runs={[]} tab="about" busy={false} started={null} local="UTC" agentName={() => 'Codex'} actions={actions} />);
    expect(about).toContain('<p class="error-message" role="status">Its channel was deleted in Discord.</p>'); expect(about).toContain('<p>Reviewer. Post to Discord was turned off</p>');
  });
});

describe('the Bots page', () => {
  it('keeps New bot in reach when the first read of the bots failed', () => {
    expect(pageShows(false, false, 0)).toBe('wait'); expect(pageShows(false, true, 0)).toBe('unread'); expect(pageShows(true, false, 0)).toBe('none'); expect(pageShows(true, true, 0)).toBe('none'); expect(pageShows(true, true, 2)).toBe('teams');
  });
  it('follows a bot whose save moved it to another folder, and not one that stayed', () => {
    const app = { folder: { kind: 'project' as const, directory: 'C:\\Work\\App' } };
    expect(movedTeam(app, { folder: { kind: 'project', directory: 'D:\\Sites\\Academy' } })).toBe('project:d:/sites/academy'); expect(movedTeam(app, { folder: { kind: 'own' } })).toBe('own');
    expect(movedTeam(app, { folder: { kind: 'project', directory: 'c:/work/app/' } })).toBeNull(); expect(movedTeam(undefined, app)).toBeNull(); expect(movedTeam(app, undefined)).toBeNull();
    // Its new folder is a copy of the same project: the same team, so the page stays.
    expect(movedTeam(app, { folder: { kind: 'project', directory: 'C:\\Work\\App-copy' }, teamDirectory: 'C:\\Work\\App' })).toBeNull();
  });
  it('says what the page is under its heading, and offers Pause all, before the bots are read', () => {
    const html = renderToStaticMarkup(<BotsPage />);
    expect(html).toContain('<h1>Bots</h1><p>A team for each project. This page shows every team, whichever project your channels have open.</p>');
    expect(html).toContain('Pause all</button>'); expect(html).toContain('Reading the bots…'); expect(html).not.toContain('<textarea');
  });
  it('lays the page out by its own box, never the screen’s: container queries, with the mock-up’s steps', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/bots.css'), 'utf8'); const page = css.slice(0, css.indexOf('.bot-avatar {'));
    expect(page).not.toMatch(/@media \((min|max)-(width|height)/); expect(page).not.toMatch(/\d(vw|vh)\b/);
    expect(page).toContain('.bots-panel { height: 100%; min-height: 0; display: flex; flex-direction: column; container: bots / inline-size; }');
    for (const step of ['@container bots (max-width: 1120px)', '@container bots (max-width: 760px)', '@container bots (max-width: 600px)', '@container bots (min-width: 1600px)', '@container bots (min-width: 2200px)', '@container bot-desk (min-width: 560px)']) expect(page, step).toContain(step);
    // The details lie over a narrow page (BotTeams.tsx reads --bot-desk), and no colour is written outside the tokens.
    expect(page).toContain('.bot-teams { --bot-desk: over;'); expect(page).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(page).toContain('@media (prefers-reduced-motion: reduce) { .bot-dot.working { animation: none; } }');
    // A state is a shape and a word as well as a colour, with or without motion: a diamond needs the person, a square waits, and the narrow roster shows the word.
    expect(page).toMatch(/\.bot-dot\.needs \{ border-radius: 2px;[^}]*transform: rotate\(45deg\); \}/); expect(page).toMatch(/\.bot-dot\.waiting \{ border-radius: 2px;/);
    expect(part(page, '@container bots (max-width: 760px)', '@container bots (max-width: 600px)')).toContain('.bot-member-short, .bot-member-state { display: block;');
  });
});

describe('teams with a record: a pause, a lead, and no bots yet (section 21)', () => {
  const record = (directory: string, change: Partial<{ paused: boolean; lead: string | null }> = {}) => ({ id: `t-${directory}`, directory, paused: false, lead: null, createdAt: '2026-12-01T00:00:00.000Z', ...change });
  const held = (item: BotView) => ({ ...item, state: 'paused', teamPaused: true }) as BotView;
  it('says a team is paused in the rail and the roster, and offers to resume the whole team where a bot’s own Pause was', () => {
    const paused = [held(scout), held(vera), quill, solo]; const list = botTeams(paused, [record('C:\\Work\\App', { paused: true })]); const app = list[1];
    const html = draw({ teams: list, team: app, bot: paused[1], data: { bots: paused, pausedAll: false } });
    expect(part(html, '<nav class="bot-rail"', '</nav>')).toContain('aria-label="App, 2 bots, paused, 2 lessons waiting for approval"');
    const roster = part(html, '<nav class="bot-roster"', '</nav>'); expect(roster).toContain('<p>The team is paused, 2 bots</p>'); expect(roster).toContain('aria-label="Vera, Reviewer, Paused with the team"');
    const main = part(html, '<section class="bot-main"', '</section>');
    expect(main).toMatch(/<button type="button" class="button secondary" title="Let the whole team work again"><svg[^>]*>.*?<\/svg>Resume the team<\/button>/); expect(main).not.toMatch(/>Pause<\/button>/);
    expect(main).toContain('<p class="ui-hint">Paused with its team: it does nothing until you resume the team. Run now does not run, and messages are not sent to it.</p>');
    // Run now is off for a paused bot, with why in its tooltip; the words beside it say the rest.
    expect(main).toMatch(/aria-label="Run now, Review new pull requests" disabled="" title="It is paused: resume it to run"/);
    // The team's overview says it too, with the same way back.
    const overview = part(draw({ teams: list, team: app, data: { bots: paused, pausedAll: false } }), '<section class="bot-main"', '</section>');
    expect(overview).toContain('<p>The team is paused.</p>'); expect(overview).toContain('Resume the team</button>'); expect(overview).toContain('<p class="ui-banner warning" role="status">The App team is paused. What its bots were doing was stopped, and they do nothing, their chats included, until you resume the team.</p>');
  });
  it('says what a bot’s own Pause does now, and turns its Run now off', () => {
    const own = { ...scout, paused: true, state: 'paused' } as BotView; const html = draw({ bot: own, data: { bots: [own, vera, quill, solo], pausedAll: false } }); const main = part(html, '<section class="bot-main"', '</section>');
    expect(main).toContain(`<p class="ui-hint">${PAUSED_NOTE}</p>`); expect(PAUSED_NOTE).toBe('Paused: what it was doing was stopped, and it does nothing until you resume it. Run now does not run, and messages are not sent to it.');
    expect(main).toMatch(/title="Let it work again"><svg[^>]*>.*?<\/svg>Resume<\/button>/); expect(main.match(/aria-label="Run now, [^"]*" disabled=""/g)).toHaveLength(3);
    expect(part(draw({ bot: scout }), '<section class="bot-main"', '</section>')).toMatch(/title="Stops what it is doing\. It does nothing until you resume it"><svg[^>]*>.*?<\/svg>Pause<\/button>/);
    const routines = renderToStaticMarkup(<BotDesk bot={own} team={teams[1]} data={{ bots, pausedAll: false }} learned={{ on: true, items: [] }} runs={[]} tab="routines" busy={false} started={null} local="UTC" agentName={() => 'Claude Code'} actions={actions} />);
    expect(routines).toContain(`<p class="ui-hint">${PAUSED_NOTE}</p>`); expect(routines).toMatch(/aria-label="Run now, Morning check" disabled="" title="It is paused: resume it to run"/);
    // Delete acts at once (Undo is in the notice): no question is drawn in its place.
    expect(routines).toContain('aria-label="Delete routine Morning check">Delete</button>'); expect(routines).not.toContain('confirm-step');
  });
  it('shows a team with no bots yet: in the rail, an empty roster with Add a bot, and what to do first', () => {
    const list = botTeams(bots, [record('E:\\New\\Viewer')]); const empty = list.find((team) => team.name === 'Viewer')!; const html = draw({ teams: list, team: empty });
    expect(part(html, '<nav class="bot-rail"', '</nav>')).toContain('aria-label="Viewer, no bots"');
    const roster = part(html, '<nav class="bot-roster"', '</nav>'); expect(roster).toContain('<p>no bots</p>'); expect(roster).not.toContain('<h3>Bots</h3>'); expect(roster.match(/data-member=/g)).toHaveLength(1);
    expect(roster).toMatch(/<div class="bot-roster-foot"><button type="button" class="button secondary" data-bot-add="true" aria-keyshortcuts="N" aria-label="Add a bot" title="Add a bot to this team \(N\)">/);
    const main = part(html, '<section class="bot-main"', '</section>'); expect(main).toContain('<h3>No bots in Viewer yet</h3>'); expect(main).toContain('Its bots will work in E:\\New\\Viewer. Start with a team lead: it answers what you ask here and hands work to the others as you add them.');
    expect(main).toMatch(/<button type="button" class="button primary"><svg[^>]*>.*?<\/svg>Add a bot<\/button>/);
  });
  it('keeps the wizard for bots that are not in a project, which have no team to manage', () => {
    const roster = part(draw({ team: teams[2] }), '<nav class="bot-roster"', '</nav>');
    expect(roster).not.toContain('Team actions'); expect(roster).toMatch(/aria-label="New bot" title="New bot, from a ready-made routine \(N\)"/); expect(roster).not.toContain('aria-label="Add a bot"');
    // A project's team has Team actions: a menu button that names itself, closed until pressed.
    expect(part(draw(), '<nav class="bot-roster"', '</nav>')).toMatch(/<button class="tr-menu-button icon-button\s*" aria-label="Team actions" title="Team actions" aria-haspopup="menu" aria-expanded="false">/);
  });
  it('shows who leads under About, with the way to change it, and says what a lead does', () => {
    const lead = { ...scout, role: 'lead', lead: true } as BotView; const reviewer = { ...vera, role: 'reviewer' } as BotView; const list = botTeams([lead, reviewer], [record('C:\\Work\\App', { lead: 'a' })]);
    const about = (bot: BotView) => renderToStaticMarkup(<BotDesk bot={bot} team={list[0]} data={{ bots: [lead, reviewer], pausedAll: false }} learned={{ on: true, items: [] }} runs={[]} tab="about" busy={false} started={null} local="UTC" agentName={() => 'Claude Code'} actions={actions} />);
    expect(about(lead)).toContain('<dt>Role</dt><dd>Team lead<small>Scout leads the App team. The lead answers what you ask in the team room, or hands it to the right bot.</small></dd>'); expect(about(lead)).toContain('>Stop leading the team</button>');
    expect(about(reviewer)).toContain('<dt>Role</dt><dd>Reviewer<small>Scout leads the App team. The lead answers what you ask in the team room, or hands it to the right bot.</small></dd>'); expect(about(reviewer)).toContain('>Lead the team instead of Scout</button>');
  });
  it('says under About that a Claude Code or Codex bot can be written to in its Discord channel, and no other', () => {
    const about = (engine: BotView['engine']) => renderToStaticMarkup(<BotDesk bot={{ ...scout, engine, discord: { on: true, full: false, handoffs: false, channel: 'scout', note: null, talk: true, level: 'ask', minutes: 15 } } as BotView} team={teams[1]} data={{ bots, pausedAll: false }} learned={{ on: true, items: [] }} runs={[]} tab="about" busy={false} started={null} local="UTC" agentName={() => 'Codex'} actions={actions} />);
    for (const engine of ['claude', 'codex'] as const) expect(about({ engine, model: '' })).toContain('Posts to Discord in #scout; you can write to it there.');
    for (const engine of [{ engine: 'gemini', model: '' }, { engine: 'custom', agent: 'hermes', model: '' }] as const) expect(about(engine)).toContain('Posts to Discord in #scout.');
  });
  it('keeps Team actions and Add a bot in reach at every width, each with its whole name', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/bots.css'), 'utf8');
    // Narrow: the team's title leaves, its menu stays; the foot keeps its plus.
    expect(css).toMatch(/@container bots \(max-width: 760px\) \{[^@]*\.bot-team-title[^{]*\{ display: none; \}/); expect(css).not.toMatch(/\.bot-team-head[^{]*\{ display: none/);
    expect(css).toContain('.bot-roster-foot .button > span { display: none; }'); expect(css).toContain('.bot-rail-team.add .bot-rail-mark { border-style: dashed;');
  });
});

describe('the Team room in the roster and the rail (section 23)', () => {
  it('counts the room’s replies not read yet on its row and in the rail’s words, quieter than Needs you, with a dot on a team not shown', () => {
    const app = teams[1].key; const html = draw({ roomUnread: { [app]: 2 } });
    const roster = part(html, '<nav class="bot-roster"', '</nav>');
    expect(roster).toContain('data-member="team" aria-current="true" aria-label="Team room, 2 bots, 1 working, 2 lessons waiting for approval, 2 new"');
    expect(roster).toContain('<span class="ui-count waiting" aria-hidden="true">2</span><span class="ui-count done bot-member-new" aria-hidden="true">2</span></button><h3>Bots</h3>');
    const rail = part(html, '<nav class="bot-rail"', '</nav>'); expect(rail).toContain('aria-label="App, 2 bots, 1 working, 2 lessons waiting for approval, 2 new"');
    // The dot is for a team the person is not looking at; the team shown says it on its row.
    expect(rail).not.toContain('bot-rail-new'); expect(part(draw({ team: teams[0], roomUnread: { [app]: 1 } }), '<nav class="bot-rail"', '</nav>')).toContain('<span class="bot-rail-new" aria-hidden="true"></span>');
    expect(part(draw(), '<nav class="bot-roster"', '</nav>')).not.toContain('bot-member-new');
  });
  it('keeps an overview, not a room, for the bots that are in no project', () => {
    const html = draw({ team: teams[2] }); const roster = part(html, '<nav class="bot-roster"', '</nav>');
    expect(roster).toContain('aria-label="Team overview, 1 bot"'); expect(roster).toContain('<b>Team overview</b><span class="bot-member-doing">Everyone, at a glance</span>'); expect(roster).not.toContain('Team room');
    const main = part(html, '<section class="bot-main"', '</section>'); expect(main).toContain('<h2 tabindex="-1" data-bot-fallback="true">Team overview</h2>'); expect(main).not.toContain('role="log"');
  });
  it('names a run of a room request as that, in Work and Latest work, never as a deleted routine', () => {
    const ROOM = '99999999-9999-4999-8999-999999999999'; const asked = run('x9', ROOM, { trigger: 'team room', where: 'chat', startedAt: '2026-12-14T12:00:00.000Z', endedAt: '2026-12-14T12:01:00.000Z' });
    const bot = { ...scout, roomRoutine: ROOM, lastRun: asked } as BotView;
    const work = renderToStaticMarkup(<BotDesk bot={bot} team={teams[1]} data={{ bots, pausedAll: false }} learned={{ on: true, items: [] }} runs={[asked, run('x1', 'r1')]} tab="work" busy={false} started={null} local="UTC" agentName={() => 'Claude Code'} actions={actions} />);
    expect(work).toContain('<strong>Team room request</strong><span class="ui-badge success">Done</span>'); expect(work).toContain('aria-label="Show in its chat, Team room request"'); expect(work).not.toContain('A deleted routine');
    const latest = renderToStaticMarkup(<TeamSections team={botTeams([bot, vera])[0]} pausedAll={false} learned={{}} busy={false} local="UTC" actions={actions} />);
    expect(latest).toContain('<strong>Team room request</strong>');
    // A bot from a Trace before the room (no id for its room runs) keeps the older wording for a routine it no longer has.
    expect(renderToStaticMarkup(<TeamSections team={botTeams([{ ...scout, lastRun: asked } as BotView])[0]} pausedAll={false} learned={{}} busy={false} local="UTC" actions={actions} />)).toContain('<strong>A deleted routine</strong>');
  });
  it('says a bot at work on a room request is working on one, in the roster', () => {
    const busy = { ...scout, state: 'running', doing: { routineId: 'x', routine: 'Team room requests' } } as BotView;
    expect(part(draw({ teams: botTeams([busy, vera]), team: botTeams([busy, vera])[0], data: { bots: [busy, vera], pausedAll: false } }), '<nav class="bot-roster"', '</nav>')).toContain('aria-label="Scout, Team lead, Working on a team room request"');
  });
});

describe('a bot in a copy of the project', () => {
  const app = 'C:\\Work\\App'; const copy = 'C:\\Work\\App-copy'; const shown = (list: BotView[], bot: BotView | null, at = 0) => draw({ teams: botTeams(list), team: botTeams(list)[at], bot, data: { bots: list, pausedAll: false } });
  it('is in the main project’s team in the rail, told apart from a bot of its name, and its details say where it works', () => {
    const twin = view('t', 'Vera', { folder: { kind: 'project', directory: copy }, teamDirectory: app }); const list = [scout, vera, twin]; const html = shown(list, twin);
    expect(part(html, '<nav class="bot-rail"', '</nav>')).toContain('aria-label="App, 3 bots'); expect(part(html, '<nav class="bot-roster"', '</nav>')).toContain('<b>Vera (App-copy)</b>');
    expect(html).toContain(`<dt>Works in</dt><dd>${copy}<small>A copy of ${app}, whose team it is in.</small>`);
  });
  it('says why a copy’s team stays its own, in its Team room and in its bot’s details', () => {
    const note = 'Its folder is a copy of App. This team stays its own because it is paused.'; const own = view('o', 'Bram', { folder: { kind: 'project', directory: copy }, copyNote: note });
    expect(shown([own], null)).toContain(`<p class="ui-hint">${note}</p>`); expect(shown([own], own)).toContain(`<small>${note}</small>`);
  });
  it('offers no Resume the team for a bot held by a team it is not in, and says which team holds it', () => {
    const note = 'It is held because the App team is paused: resume that team to let it work.'; const held = view('h', 'Mole', { folder: { kind: 'project', directory: 'C:\\Work\\thief' }, state: 'paused', teamPaused: true, copyNote: note });
    const main = part(shown([held], held), '<section class="bot-main"', '<aside'); expect(main).toContain(note); expect(main).not.toContain('Resume the team');
  });
});
