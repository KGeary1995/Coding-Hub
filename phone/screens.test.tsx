import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PHONE_SETTINGS } from '../shared/phone-settings';
import { botAct, BotLearned, QuietRow, TaskFormView, RoomLog, TeamRoomScreen, botGroups, botNameWords, botPausedNote, BotsList, botStateWords, LeaveHandoff, LimitNote, LoadError, replyWords, SettingResults, settingNumber, teamLine, waitWords, withNextStep } from './screens';
import { unreadReplies } from './state';
import type { RemoteBots, RemoteObjective, RemoteRoom } from '../shared/remote';
import { ObjectiveProgress } from './objectives';
import type { RemoteBotChat } from '../shared/bot-chat';

describe('objective progress on the phone', () => {
  const draw = (state: RemoteObjective['state'], canRun = true, paused = false) => renderToStaticMarkup(
    <ObjectiveProgress team="team" canRun={canRun} paused={paused} act={() => {}} goal={{ state, id: 'goal', started: 1, jobs: 3, done: 2,
      calls: 5, maxCalls: 20, tokens: 123, lastCheck: false, repairs: 1, canResume: state === 'paused', edits: true, draft: true, docker: 'remote', network: false }} />);
  it('shows progress on watch-only phones and leaves blocked runs for desktop review', () => {
    const reading = draw('running', false);
    expect(reading).toContain('Reviewed edits · Remote Docker · Network off · Draft PRs allowed');
    expect(reading).toContain('2 of 3 jobs done'); expect(reading).toContain('Last Docker check failed · 1 repair');
    expect(reading).not.toContain('<button'); expect(draw('running')).toContain('Pause objective');
    expect(draw('paused')).toContain('Resume objective'); expect(draw('paused', true, true)).toMatch(/disabled=""[^>]*>Resume objective/);
    expect(draw('blocked')).not.toContain('Resume objective'); expect(draw('blocked')).toContain('Cancel objective');
    for (const state of ['done', 'cancelled'] as const) expect(draw(state)).not.toContain('<button');
  });
});

describe('what a bot learned, on the phone', () => {
  it('lists it to read, with no buttons, and nothing when there is none', () => {
    const html = renderToStaticMarkup(<BotLearned bot={{ name: 'Ops', learned: [{ kind: 'lesson', status: 'pending', routine: 'Deploy hook', at: '2026-12-07T08:00:00.000Z', text: '<i>Use the branch name.</i>' }, { kind: 'skill', status: 'saved', routine: 'Morning check', at: '2026-12-07T09:00:00.000Z' }] }} />);
    expect(html).toContain('What Ops learned'); expect(html).toContain('2 items · undo them on the computer');
    expect(html).toContain('Lesson · Deploy hook'); expect(html).toContain('· waiting for you</p>'); expect(html).toContain('&lt;i&gt;Use the branch name.&lt;/i&gt;');
    expect(html).toContain('Skill · Morning check'); expect(html).not.toContain('<button');
    expect(renderToStaticMarkup(<BotLearned bot={{ name: 'Ops' }} />)).toBe('');
  });
});
describe('leaving a handoff from the phone', () => {
  it('offers the form only to a phone that may start agents, and tells a watch-only one where to change that', () => {
    const form = (canRun: boolean) => renderToStaticMarkup(<LeaveHandoff canRun={canRun} project="app-0123456789" onSaved={() => {}} />);
    expect(form(true)).toContain('Save handoff'); expect(form(true)).toContain('<textarea');
    expect(form(false)).not.toContain('Save handoff'); expect(form(false)).not.toContain('<textarea');
    expect(form(false)).toContain('Leaving handoffs needs Can start and stop agents (Settings → Phone and computers → Phone access on the computer).');
  });
});
describe('a plan-limits reading without windows on the phone', () => {
  it('shows a failed check in the danger colour, with what to do next', () => {
    expect(renderToStaticMarkup(<LimitNote limit={{ error: 'Codex could not be started.', failed: true }} />)).toBe('<p class="limit-failed">Codex could not be started. Refresh to try again, or check the agent on the computer.</p>');
  });
  it('shows a fact dim, and so does an older reading that does not say which it is', () => {
    for (const failed of [false, undefined]) expect(renderToStaticMarkup(<LimitNote limit={{ error: 'This Codex account has no usage limits to show.', failed }} />)).toBe('<p class="dim">This Codex account has no usage limits to show.</p>');
  });
  it('shows nothing for a reading with windows', () => {
    expect(renderToStaticMarkup(<LimitNote limit={{ error: null, failed: true }} />)).toBe('');
  });
  it('says an earlier reading kept while Hermes cannot be read, with when it was read, instead of the check’s words', () => {
    expect(renderToStaticMarkup(<LimitNote limit={{ error: null, failed: false, kept: 'No gateway.', checkedAt: new Date().toISOString() }} />)).toMatch(/^<p class="dim">As of .+, the last reading: No gateway\.<\/p>$/);
  });
});
describe('Find a setting on the phone', () => {
  const found = (query: string) => renderToStaticMarkup(<SettingResults query={query} onOpen={() => {}} />);
  it('lists a setting the phone has as a button, under the computer\'s section name', () => {
    const markup = found('safe commands');
    expect(markup).toContain('<button type="button" class="setting-result"><strong>Let agents run safe commands without asking</strong><span class="meta">Agents</span></button>');
    expect(markup).toContain('1 setting found');
    // Watching pull requests and cleaning up are on the phone too, not only on the computer, under Tasks and checks (1.65).
    expect(found('pull request')).toContain('<button type="button" class="setting-result"><strong>Watch each task&#x27;s pull request</strong><span class="meta">Tasks and checks</span></button>');
    expect(found('cleanup')).toContain('<button type="button" class="setting-result"><strong>Clean up finished work by itself</strong><span class="meta">Tasks and checks</span></button>');
  });
  it('shows a computer-only setting with where it is changed, never as a button and never hidden', () => {
    for (const [query, name, where] of [['backup', 'Local backup and recovery', 'Settings → Backup and data'], ['pair', 'Phone access', 'Settings → Phone and computers'], ['hooks', 'Event hooks', 'Settings → Extend Trace'], ['drive folder', 'Local Drive folder', 'Settings → Phone and computers'], ['updates', 'Application updates', 'Settings → Updates and support'], ['advanced', 'Show advanced tools', 'Settings → Appearance and keyboard']]) {
      const markup = found(query);
      expect(markup, query).toContain(`<div class="setting-result"><strong>${name}</strong><span class="meta">Change this on your computer: ${where}</span></div>`);
      expect(markup, query).not.toContain(`<button type="button" class="setting-result"><strong>${name}`);
    }
  });
  it('mixes both kinds in one list, and says when nothing matches', () => {
    const markup = found('budget');
    expect(markup).toContain('<button type="button" class="setting-result"><strong>Daily token budget</strong>'); expect(markup).toContain('<div class="setting-result"><strong>Model pricing</strong><span class="meta">Change this on your computer: Settings → Alerts and budget</span></div>');
    expect(found('no such thing')).toContain('No setting found');
  });
  it('takes a budget only in the range the computer keeps, and an empty field as none', () => {
    expect([settingNumber('tokens', ''), settingNumber('tokens', ' 250000 '), settingNumber('tokens', '0'), settingNumber('tokens', '1.5'), settingNumber('tokens', 'abc')]).toEqual([null, 250000, undefined, undefined, undefined]);
    expect([settingNumber('dollars', '12.5'), settingNumber('dollars', '0'), settingNumber('dollars', '-3')]).toEqual([12.5, undefined, undefined]);
    expect([settingNumber('percent', '80'), settingNumber('percent', '49'), settingNumber('percent', '100'), settingNumber('percent', '75.5'), settingNumber('percent', '')]).toEqual([80, undefined, undefined, undefined, null]);
  });
});
describe('a screen that could not be read', () => {
  it('says why and offers Retry, with a next step when there is one', () => {
    const html = renderToStaticMarkup(<LoadError message="Usage could not be read." onRetry={() => {}} next="Open Settings on the computer." />);
    expect(html).toContain('role="alert"'); expect(html).toContain('Usage could not be read. Open Settings on the computer.'); expect(html).toContain('>Retry</button>');
  });
});

describe('a failure and what to do next (audit A16)', () => {
  it('ends the CLI\'s message with a stop when it has none, so the next step is its own sentence', () => {
    expect(withNextStep('Unsupported fixture method', 'Refresh to try again.')).toBe('Unsupported fixture method. Refresh to try again.');
    expect(withNextStep('Codex could not be started. ', 'Refresh.')).toBe('Codex could not be started. Refresh.');
    expect(renderToStaticMarkup(<LimitNote limit={{ error: 'Unsupported fixture method', failed: true }} />)).toBe('<p class="limit-failed">Unsupported fixture method. Refresh to try again, or check the agent on the computer.</p>');
  });
});

describe('a paused bot, and two bots of one name, on the phone (docs/bots.md, section 21)', () => {
  it('says what Pause holds now, and whose pause it is', () => {
    expect(botStateWords({ state: 'paused', paused: true }, false)).toBe('Paused'); expect(botStateWords({ state: 'paused', paused: false, teamPaused: true }, false)).toBe('Paused with its team');
    expect(botStateWords({ state: 'paused', paused: true, teamPaused: true }, false)).toBe('Paused'); expect(botStateWords({ state: 'paused', paused: false, teamPaused: true }, true)).toBe('Paused'); expect(botStateWords({ state: 'running', paused: false }, false)).toBe('Running');
    expect(botPausedNote({ state: 'paused', paused: true }, false)).toBe('Paused: it runs nothing and takes no messages until you resume it.');
    expect(botPausedNote({ state: 'paused', paused: false, teamPaused: true }, false)).toBe('Its team is paused: it runs nothing and takes no messages until the team is resumed.');
    // Every bot paused is said by the list's own Resume all; a bot at work has nothing to say.
    expect(botPausedNote({ state: 'paused', paused: true }, true)).toBe(''); expect(botPausedNote({ state: 'idle', paused: false }, false)).toBe('');
  });
  it('shows a bot’s team beside its name only when another bot has that name', () => {
    expect(botNameWords({ name: 'Quill', team: 'Academy' })).toBe('Quill · Academy'); expect(botNameWords({ name: 'Vera' })).toBe('Vera');
  });
});

describe('the phone’s Bots screen, by team (docs/bots.md, section 24)', () => {
  const bot = (id: string, name: string, teamKey: string, more: Partial<RemoteBots['bots'][number]> = {}): RemoteBots['bots'][number] => ({ id, name, title: 'Reviewer', avatar: { initial: name[0], color: '#4f8cff' }, agent: 'Claude Code', state: 'idle', paused: false, lastRun: null, nextAt: null, chatSessionId: `chat-${id}`, routines: [{ id: `routine-${id}`, name: 'Morning check', trigger: 'Weekdays at 08:00', paused: false }], teamKey, doing: 'Ready', ...more });
  const lesson = { kind: 'lesson' as const, id: 'lesson-1', routine: 'Deploy hook', at: '2026-12-07T08:00:00.000Z', text: '<i>Use the branch name.</i>\nTag after the build.' }; const skill = { kind: 'skill' as const, id: 'routine-vera', routine: 'Morning check', at: '2026-12-07T09:00:00.000Z' };
  const data: RemoteBots = { pausedAll: false, teams: [{ key: 'tacademy', name: 'Academy', paused: true, lead: null }, { key: 'thub', name: 'Coding-Hub', paused: false, lead: 'scout' }, { key: 'tempty', name: 'Empty-Site', paused: false, lead: null }, { key: 'own', name: 'Not in a project', paused: false, lead: null, own: true }],
    bots: [bot('vera', 'Vera', 'thub', { needs: 3, waiting: [lesson, skill], problem: 'A routine needs a new secret', doing: 'Wants to keep a lesson and save a skill. A routine needs a new secret' }), bot('scout', 'Scout', 'thub', { title: 'Team lead', state: 'running', doing: 'Working on Morning check' }), bot('quill', 'Quill', 'tacademy', { state: 'paused', teamPaused: true, doing: 'Paused with the team' }), bot('solo', 'Solo', 'own')] };
  const chats: RemoteBotChat[] = [{ botId: 'scout', sessionId: 'chat-scout', running: true, runId: 'run-1', busy: false, waiting: 'Approve Write: notes.txt', workspace: false, queued: 0, engine: 'claude', replies: { since: 'A', count: 3 } }, { botId: 'vera', sessionId: 'chat-vera', running: false, runId: null, busy: false, waiting: null, workspace: false, queued: 0, engine: 'claude', replies: { since: 'A', count: 1 } }];
  const draw = (canRun: boolean, from: RemoteBots = data, seen: Record<string, { since: string; count: number }> = { scout: { since: 'A', count: 1 } }) => renderToStaticMarkup(<BotsList data={from} chats={chats} seen={seen} canRun={canRun} act={() => {}} openChannel={() => {}} openBotChat={() => {}} />);

  it('draws a heading for each team in the computer’s order, with its bots under it, their role and what each is doing in words', () => {
    const html = draw(true); const at = (text: string) => { const index = html.indexOf(text); expect([text, index >= 0]).toEqual([text, true]); return index; };
    // Teams in order, each bot under its own team's heading.
    const order = ['>Academy<', '>Quill<', '>Coding-Hub<', '>Vera<', '>Scout<', '>Empty-Site<', '>Not in a project<', '>Solo<'].map((text) => at(text === '>Academy<' || text === '>Coding-Hub<' || text === '>Empty-Site<' || text === '>Not in a project<' ? text.replace('<', '') : text.replace('>', '<strong>')));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html.match(/<section class="bot-team"/g)).toHaveLength(4); expect(html.match(/<h2 id="team-/g)).toHaveLength(4);
    // Role (the bot's title), and its state in the computer's own words.
    expect(html).toContain('Team lead · Claude Code'); expect(html).toContain('<span class="dim">Working on Morning check</span>'); expect(html).toContain('<span class="dim">Paused with the team</span>');
    // What needs the person and unread replies, as counts in words: Vera's lesson and skill, Scout's approval and its 2 replies not read here, Vera's 1.
    expect(html).toContain('<span class="bot-needs">3 things wait for you</span> · <span class="bot-unread">1 new reply</span>'); expect(html).toContain('<span class="bot-needs">1 thing waits for you</span> · <span class="bot-unread">2 new replies</span>');
    expect(html).toContain('2 bots, 1 working, 4 things wait for you, 3 new replies · Led by Scout'); expect(html).toContain('1 bot, paused'); expect(html).toContain('no bots'); expect(html).toContain('No bots in this team yet. Add one on the computer (Bots).');
    // Everything the screen did before is still there.
    expect(html.match(/>Open chat</g)!.length).toBeGreaterThanOrEqual(4); expect(html.match(/>Run now</g)).toHaveLength(4); expect(html).toContain('>Pause</button>');
    // A paused bot's Run now is off, and why is said.
    expect(html).toContain('Its team is paused: it runs nothing and takes no messages until the team is resumed.'); expect(html.match(/disabled=""[^>]*>Run now</g)).toHaveLength(1);
  });

  it('shows a team’s pause, and Pause the team or Resume the team only to a phone that may start and stop agents; never for the bots with their own folder', () => {
    const may = draw(true);
    expect(may).toContain('aria-label="Resume the team Academy">Resume the team</button>'); expect(may).toContain('aria-label="Pause the team Coding-Hub">Pause the team</button>'); expect(may).toContain('aria-label="Pause the team Empty-Site"');
    expect(may).not.toContain('the team Not in a project'); expect(may).toContain('This team is paused: its bots run nothing and take no messages until the team is resumed.');
    const watch = draw(false);
    expect(watch).not.toMatch(/the team<\/button>/); expect(watch).not.toContain('>Pause</button>'); expect(watch).not.toContain('>Run now<'); expect(watch).not.toContain('>Approve<'); expect(watch).not.toContain('>Dismiss<');
    // It still reads everything: the pause, the counts, and what waits.
    expect(watch).toContain('This team is paused: its bots run nothing and take no messages until the team is resumed on the computer, or from a phone that may start and stop agents.');
    expect(watch).toContain('2 bots, 1 working, 4 things wait for you'); expect(watch).toContain('Approving and dismissing needs Can start and stop agents'); expect(watch).toContain('>Open chat<');
  });

  it('gathers a team’s Needs you in one place, every thing its heading counts: an approval in a chat, what is wrong with a bot, each lesson (Approve, Dismiss) and each skill (Read skill, Dismiss; its text is read and approved in the bot’s settings)', () => {
    const html = draw(true);
    // The card lists as many things as the heading's number says, and the same number: nothing is counted that is not a line here.
    expect(html.match(/<div class="phone-card team-needs">/g)).toHaveLength(1); expect(html).toContain('<h3>Needs you<span class="count waiting">4</span></h3>'); expect(html).toContain('>Coding-Hub<span class="count waiting" aria-hidden="true">4</span></h2>');
    expect(html.slice(html.indexOf('team-needs'), html.indexOf('</ul>', html.indexOf('team-needs'))).match(/<li /g)).toHaveLength(4);
    // What is wrong with a bot: said, with where it is put right.
    expect(html).toContain('<strong>Vera: A routine needs a new secret</strong>'); expect(html).toContain('Put this right on the computer: open Bots there and choose Vera.');
    expect(html).toContain('Scout asks in its chat'); expect(html).toContain('Approve Write: notes.txt'); expect(html).toContain('aria-label="Open Scout’s chat to answer"');
    // A lesson is shown whole and as text (never as markup); a skill's text is not in the polled list: it is read in the bot's settings.
    expect(html).toContain('Vera wants to keep a lesson'); expect(html).toContain('&lt;i&gt;Use the branch name.&lt;/i&gt;\nTag after the build.'); expect(html).toContain('<strong>Vera offers a skill for Morning check</strong>'); expect(html).toContain('Its text is in Vera’s settings.');
    expect(html).toContain('aria-label="Approve Vera’s lesson from Deploy hook"'); expect(html).toContain('aria-label="Dismiss Vera’s lesson from Deploy hook"'); expect(html).toContain('aria-label="Dismiss Vera’s skill from Morning check"');
    // A skill is approved in the bot's settings, where its text is read: the card has one Approve, the lesson's.
    expect(html).not.toContain('Approve Vera’s skill'); expect(html.match(/>Approve</g)).toHaveLength(1); expect(html.match(/>Dismiss</g)).toHaveLength(2);
  });
  it('offers Read skill beside an offered skill to every phone, a watch-only one too (it opens the bot’s settings, where the text is read)', () => {
    const tools = { manage: async () => true, openSettings: () => {}, adding: null, setAdding: () => {} };
    for (const canRun of [true, false]) { const html = renderToStaticMarkup(<BotsList data={data} chats={chats} seen={{}} canRun={canRun} act={() => {}} openChannel={() => {}} openBotChat={() => {}} tools={tools} />); expect(html).toContain('aria-label="Read Vera’s skill from Morning check"'); expect(html).toContain('>Read skill</button>'); }
  });

  it('keeps the flat list for a computer that sends no teams, and counts unread replies from what this phone has read', () => {
    const { teams: _teams, ...old } = data; const flat = draw(true, { ...old, bots: old.bots.map(({ teamKey: _key, doing: _doing, ...item }) => item) });
    expect(flat).not.toContain('bot-team'); expect(flat.match(/<article/g)).toHaveLength(4); expect(flat).toContain('<span class="dim">Running</span>'); expect(flat).toContain('Paused with its team');
    expect(botGroups({ pausedAll: false, bots: old.bots })).toHaveLength(1); expect(botGroups(data).map((group) => [group.team?.name, group.bots.map((item) => item.name)])).toEqual([['Academy', ['Quill']], ['Coding-Hub', ['Vera', 'Scout']], ['Empty-Site', []], ['Not in a project', ['Solo']]]);
    // A bot whose team the list does not name is still shown.
    expect(botGroups({ ...data, bots: [...data.bots, bot('lost', 'Lost', 'tgone')] }).at(-1)).toMatchObject({ team: null, bots: [{ name: 'Lost' }] });
    expect(unreadReplies({ since: 'A', count: 3 }, { since: 'A', count: 1 })).toBe(2); expect(unreadReplies({ since: 'A', count: 3 }, undefined)).toBe(3); expect(unreadReplies(undefined, { since: 'A', count: 1 })).toBe(0);
    // The computer started again: it counts from nothing, and all it counted since is unread. A count behind what was read is none.
    expect(unreadReplies({ since: 'B', count: 1 }, { since: 'A', count: 5 })).toBe(1); expect(unreadReplies({ since: 'A', count: 1 }, { since: 'A', count: 5 })).toBe(0);
    expect(teamLine({ paused: false }, [], 0, 0)).toBe('no bots'); expect(waitWords(1)).toBe('1 thing waits for you'); expect(replyWords(2)).toBe('2 new replies');
    // A chat that is still a channel on the computer has no count here: it is read as that channel.
    expect(renderToStaticMarkup(<BotsList data={data} chats={chats.map((chat) => ({ ...chat, workspace: true }))} seen={{}} canRun act={() => {}} openChannel={() => {}} />)).not.toContain('bot-unread');
    // Read everything: no count is shown.
    expect(draw(true, data, { scout: { since: 'A', count: 3 }, vera: { since: 'A', count: 1 } })).not.toContain('bot-unread');
  });
});

describe('a bot action from the phone (docs/bots.md, section 24)', () => {
  it('reads the list again whether the computer did it or refused it, and says which', async () => {
    const said: { text: string; undo?: unknown }[] = []; let reads = 0; const undo = { action: { action: 'lesson-undismiss' as const, botId: 'b', id: 'l' }, done: 'The lesson waits for you again.' };
    await botAct(async () => ({}), 'Lesson dismissed.', undo, (note) => said.push(note), () => { reads++; });
    expect(said).toEqual([{ text: 'Lesson dismissed.', undo }]); expect(reads).toBe(1);
    // Refused: the computer's own sentence, no Undo for what was not done, and the list as it is now (the one on the screen was stale).
    await botAct(async () => { throw new Error('This lesson is no longer waiting. Refresh the list.'); }, 'Approved.', undo, (note) => said.push(note), () => { reads++; });
    expect(said[1]).toEqual({ text: 'This lesson is no longer waiting. Refresh the list.' }); expect(reads).toBe(2);
  });
  it('says a pause as the computer worded it once its background runner answered, not its own guess (audit finding 8)', async () => {
    const said: { text: string }[] = [];
    await botAct(async () => ({ ok: true, said: 'Tess paused: the run it started while Trace was closed is still being stopped.' }), 'Tess paused.', undefined, (note) => said.push(note), () => {});
    await botAct(async () => ({ ok: true }), 'Tess paused.', undefined, (note) => said.push(note), () => {});
    expect(said.map((note) => note.text)).toEqual(['Tess paused: the run it started while Trace was closed is still being stopped.', 'Tess paused.']);
  });
});

describe('a team’s room on the phone (docs/bots.md, section 23.9)', () => {
  const room: RemoteRoom = { team: { key: 'thub', name: 'Coding-Hub', paused: false, lead: 'scout' }, working: [{ botId: 'vera', work: 'w2', state: 'working' }], messages: [
    { kind: 'person', id: 'p1', at: '2026-12-15T09:00:00.000Z', text: '<b>Review the latest change</b>', ask: 'Review the latest change' },
    { kind: 'work', id: 'w1', at: '2026-12-15T09:00:01.000Z', botId: 'scout', name: 'Scout', request: 'p1', state: 'done', routing: true, text: 'I will ask Vera.' },
    { kind: 'handoff', id: 'h1', at: '2026-12-15T09:00:02.000Z', fromName: 'Scout', toName: 'Vera', note: 'Read the diff.' },
    { kind: 'work', id: 'w2', at: '2026-12-15T09:00:03.000Z', botId: 'vera', name: 'Vera', request: 'p1', state: 'working', from: { name: 'Scout' } },
    { kind: 'work', id: 'w3', at: '2026-12-15T09:00:04.000Z', botId: 'tess', name: 'Tess', request: 'p1', state: 'failed', text: 'The tests did not start.' },
    { kind: 'note', id: 'n1', at: '2026-12-15T09:00:05.000Z', text: 'Quill is paused and did not see this.' }] };
  const draw = (canRun: boolean, from: RemoteRoom = room) => renderToStaticMarkup(<RoomLog room={from} canRun={canRun} busy={false} onStop={() => {}} />);
  it('draws the person’s message as text, a hand-off line, the computer’s note and each bot’s card with its state and result', () => {
    const html = draw(true);
    expect(html).toContain('&lt;b&gt;Review the latest change&lt;/b&gt;'); expect(html).not.toContain('<b>');
    expect(html).toContain('Scout handed this to Vera'); expect(html).toContain('Read the diff.'); expect(html).toContain('Quill is paused and did not see this.');
    expect(html).toContain('<strong>Scout</strong><span class="dim">Done</span>'); expect(html).toContain('I will ask Vera.'); expect(html).toContain('<strong>Vera</strong><span class="dim">Working</span>');
    expect(html).toContain('<p class="room-result run-failed">The tests did not start.</p>'); expect(html).toContain('<span class="dim">Failed</span>');
    // The card's title is the request in a few words, as the computer's room has it.
    expect(html).toContain('Review the latest change</p>');
  });
  it('offers Stop only on a card that is waiting or working, and only to a phone that may start and stop agents', () => {
    const html = draw(true); expect(html.match(/>Stop</g)).toHaveLength(1); expect(html).toContain('aria-label="Stop Vera’s work on this request"');
    expect(draw(false)).not.toContain('>Stop<');
    expect(draw(true, { ...room, messages: [{ ...(room.messages[3] as Extract<RemoteRoom['messages'][number], { kind: 'work' }>), state: 'waiting' }] })).toContain('>Stop<');
  });
  it('says so when nothing has been asked', () => { expect(draw(true, { ...room, messages: [], working: [] })).toBe('<p class="dim">Nothing has been asked of this team yet.</p>'); });
  it('draws its heading and the way back before the room is read, with no message box yet (static markup runs no effects; the 403 for a watch-only phone is the computer’s, tested on the route)', () => {
    const html = renderToStaticMarkup(<TeamRoomScreen team={{ key: 'thub', name: 'Coding-Hub' }} canRun={false} onBack={() => {}} />);
    expect(html).toContain('Coding-Hub team room'); expect(html).toContain('Back to Bots'); expect(html).not.toContain('<textarea');
  });
  it('opens from a team’s heading in the Bots list, for a team with bots, never for the bots with their own folder', () => {
    const bots: RemoteBots = { pausedAll: false, teams: [{ key: 'thub', name: 'Coding-Hub', paused: false, lead: null }, { key: 'tempty', name: 'Empty-Site', paused: false, lead: null }, { key: 'own', name: 'Not in a project', paused: false, lead: null, own: true }],
      bots: [{ id: 'vera', name: 'Vera', title: '', avatar: { initial: 'V', color: '#4f8cff' }, agent: 'Claude Code', state: 'idle', paused: false, lastRun: null, nextAt: null, chatSessionId: 'c1', routines: [], teamKey: 'thub' }, { id: 'solo', name: 'Solo', title: '', avatar: { initial: 'S', color: '#4f8cff' }, agent: 'Claude Code', state: 'idle', paused: false, lastRun: null, nextAt: null, chatSessionId: 'c2', routines: [], teamKey: 'own' }] };
    const html = renderToStaticMarkup(<BotsList data={bots} chats={null} seen={{}} canRun={false} act={() => {}} openChannel={() => {}} openRoom={() => {}} />);
    expect(html.match(/>Team room</g)).toHaveLength(1); expect(html).toContain('aria-label="Open the Coding-Hub team room"'); expect(html).not.toContain('Open the Empty-Site team room'); expect(html).not.toContain('Open the Not in a project team room');
    expect(renderToStaticMarkup(<BotsList data={bots} chats={null} seen={{}} canRun={false} act={() => {}} openChannel={() => {}} />)).not.toContain('Team room');
  });
});

describe('a task on the phone', () => {
  const projects = [{ directory: '/work/app', name: 'app', open: true }, { directory: '/work/api', name: 'api', open: false }];
  const form = { title: 'Fix', details: 'd', notes: 'n', directory: '/work/app', sessionId: '' };
  it('chooses its folder only among the computer\'s projects and its channel among the computer\'s channels', () => {
    const html = renderToStaticMarkup(<TaskFormView form={form} projects={projects} channels={[{ sessionId: 's1', label: 'CH1 · One' }]} busy={false} error="" onChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
    expect(html).toContain('New task'); expect(html).toContain('app · /work/app (open project)'); expect(html).toContain('api · /work/api'); expect(html).toContain('CH1 · One'); expect(html).not.toContain('type="text" value="/work');
    expect(renderToStaticMarkup(<TaskFormView form={{ ...form, id: 't' }} projects={projects} channels={[]} busy error="That folder is not one of this computer’s projects." onChange={() => {}} onSave={() => {}} onCancel={() => {}} />)).toMatch(/Edit task.*role="alert".*disabled/s);
  });
  it('shows the bots\' quiet hours as a switch and two times, only while on', () => {
    const setting = PHONE_SETTINGS.find((item) => item.field === 'quietHours')!;
    const html = (value: { from: string; to: string } | null) => renderToStaticMarkup(<QuietRow setting={setting} value={value} disabled={false} onSave={() => {}} onRefuse={() => {}} />);
    expect(html(null)).toContain('Quiet hours for bots'); expect(html(null)).not.toContain('type="time"'); expect(html({ from: '22:00', to: '07:00' })).toContain('value="22:00"'); expect(html({ from: '22:00', to: '07:00' })).toContain('value="07:00"');
  });
});
