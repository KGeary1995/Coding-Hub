import { describe, expect, it } from 'vitest';
import { changeable, channelState, chosenFolder, contextOf, duplicates, factWords, filterHistory, folderOptions, fullAccessWords, needsFullAccessConfirm, pastesPicture, PICTURE_LIMIT, pictureProblem, pruneAnswered, REVIEW_NOTE, taskForm, taskMoves, taskRequest, resetText, STATE_WORD, stateTone, tabOutdated, taskFlag, waitingAnswer, watchesOnly } from './state';
import { approvalKeys } from '../shared/terminal-approval';
import { sessionTopic } from '../shared/channel-name';
import { PHONE_ACCESS_PLACE, OTHER_COMPUTERS_PLACE, SETTINGS_SECTIONS, settingsPlace, WATCH_ONLY } from '../shared/settings-index';

const channel = (more: Partial<Parameters<typeof channelState>[0]> = {}) => ({ attention: null, running: true, engine: 'claude' as const, ...more });

describe('a channel’s state word on the phone', () => {
  it('says Working only while a turn is under way, and Ready between turns', () => {
    expect(STATE_WORD[channelState(channel())]).toBe('Working');
    expect(STATE_WORD[channelState(channel({ ready: true }))]).toBe('Ready');
    expect(stateTone(channel())).toBe('claude'); expect(stateTone(channel({ ready: true }))).toBe('ready');
  });
  it('puts Needs you, Replied, Failed and Idle before it, as the tiles do', () => {
    expect(channelState(channel({ attention: 'Claude needs your permission to use Bash', ready: true }))).toBe('waiting');
    expect(channelState(channel({ running: false, failed: 'exited', finished: true }))).toBe('finished');
    // A hierarchy Round Table's plan at review is Needs you, as on the tile; a discussion's "Your turn" is only Ready.
    expect(STATE_WORD[channelState(channel({ review: true, done: true }))]).toBe('Needs you');
    expect(channelState(channel({ done: true, ready: true }))).toBe('done'); expect(STATE_WORD.done).toBe('Replied');
    expect(channelState(channel({ running: false, failed: 'exit 1' }))).toBe('failed');
    expect(channelState(channel({ running: false }))).toBe('idle');
  });
});

describe('Allow and Deny on a terminal channel’s approval', () => {
  it('answer Claude Code and Codex permission prompts with their own list: Enter takes Yes, Esc is their No', () => {
    expect(approvalKeys('claude', 'permission')).toEqual({ allow: '\r', deny: '\x1b' });
    expect(approvalKeys('codex', 'permission')).toEqual({ allow: '\r', deny: '\x1b' });
  });
  it('are not offered where the prompt’s keys are not known (Gemini, custom agents), nor for a plain terminal', () => {
    expect(approvalKeys('gemini', 'permission')).toBeNull(); expect(approvalKeys('custom', 'permission')).toBeNull(); expect(approvalKeys('shell', 'permission')).toBeNull();
  });
  it('are not offered for a question, a plan, a line read from the screen, or nothing said', () => {
    for (const kind of ['question', 'plan', 'screen', null, undefined] as const) expect(approvalKeys('claude', kind)).toBeNull();
  });
});

describe('what a phone’s waiting banner offers', () => {
  const asks = (more: Partial<Parameters<typeof waitingAnswer>[0]> = {}) => ({ attention: 'Claude needs your permission to use Bash', attentionId: 'a1', engine: 'claude' as const, waitingFor: 'permission' as const, ...more });
  const runs = { canRun: true, computer: 'here' };
  it('offers Allow and Deny only for a permission prompt that this phone may answer', () => {
    expect(waitingAnswer(asks(), runs)).toBe('buttons'); expect(waitingAnswer(asks({ engine: 'codex' }), runs)).toBe('buttons');
    expect(waitingAnswer(asks(), { canRun: false, computer: 'here' })).toBe('words');
    expect(waitingAnswer(asks({ computer: { id: 'other', name: 'Other' } }), runs)).toBe('words');
    expect(waitingAnswer(asks({ chat: true }), runs)).toBe('words');
  });
  it('words its message alone for a question, a plan, a screen-read “?” line, or a CLI that did not say, whatever its words', () => {
    for (const waitingFor of ['question', 'plan', 'screen', undefined] as const) expect(waitingAnswer(asks({ waitingFor, attention: 'Approve this? Permission needed' }), runs)).toBe('words');
  });
  it('asks for the keys on the screen for a Gemini or custom agent’s permission prompt', () => {
    expect(waitingAnswer(asks({ engine: 'gemini', attention: 'Approve Bash: git status' }), runs)).toBe('keys');
    expect(waitingAnswer(asks({ engine: 'custom' }), runs)).toBe('keys');
  });
  it('says a request this phone heard was answered meanwhile, until the channel moves on', () => {
    const answered = new Set(['a1']);
    expect(waitingAnswer(asks(), runs, answered)).toBe('answered');
    // The same words asked again are another request, with its own buttons.
    expect(waitingAnswer(asks({ attentionId: 'a2' }), runs, answered)).toBe('buttons');
  });
  it('forgets answered requests no channel waits on, so one stale answer never hides later ones', () => {
    const answered = new Set(['a1', 'a2']); pruneAnswered(answered, [{ attentionId: 'a2' }, {}]);
    expect([...answered]).toEqual(['a2']);
  });
  it('offers no buttons for a request without an id (a computer from before ids): an answer could not name it', () => {
    expect(waitingAnswer(asks({ attentionId: undefined }), runs)).toBe('words');
  });
});

describe('a task’s flag, on Needs you and on its card', () => {
  it('names why it needs the person, and nothing for one that does not', () => {
    expect(taskFlag({ status: 'review' })).toBe('ready for review');
    expect(taskFlag({ status: 'working', outcome: 'stopped' })).toBe('channel stopped');
    expect(taskFlag({ status: 'working', outcome: 'quiet' })).toBe('gone quiet');
    expect(taskFlag({ status: 'working', outcome: 'finished' })).toBeNull();
    expect(taskFlag({ status: 'working' })).toBeNull(); expect(taskFlag({ status: 'todo', outcome: 'failed' })).toBeNull();
  });
});

describe('when a plan limit resets', () => {
  const now = Date.parse('2026-12-12T10:00:00.000Z');
  it('says it in minutes, hours, then a day and time', () => {
    expect(resetText('2026-12-12T10:40:00.000Z', now)).toBe('resets in 40 min');
    expect(resetText('2026-12-12T15:00:00.000Z', now)).toBe('resets in 5 h');
    expect(resetText('2026-12-15T09:00:00.000Z', now)).toMatch(/^resets \S+/);
    expect(resetText('2026-12-12T09:00:00.000Z', now)).toBe('resets now');
  });
  it('keeps a time the CLI words itself, and says nothing without one', () => {
    expect(resetText('Oct 31 at 7:59am', now)).toBe('resets Oct 31 at 7:59am'); expect(resetText(null, now)).toBe('');
  });
});

describe('a channel’s topic', () => {
  it('is never a program’s path, which a terminal shows before its CLI names it', () => {
    for (const title of ['C:\\Program Files\\nodejs\\node.exe', '/usr/bin/node', 'node.exe', 'C:\\Windows\\System32\\cmd.exe']) expect(sessionTopic(title, 'codex', 'tour-project'), title).toBeNull();
    for (const title of ['Fix the login bug', '/review the diff', '.env handling', 'Run tests.exe now']) expect(sessionTopic(title, 'claude', 'tour-project'), title).toBe(title);
  });
});

describe('where the phone sends a person in the computer’s Settings', () => {
  it('names the section the computer has, from one place', () => {
    const section = SETTINGS_SECTIONS.find((item) => item.id === 'devices')!.title;
    expect(PHONE_ACCESS_PLACE).toBe(`Settings → ${section} → Phone access`); expect(OTHER_COMPUTERS_PLACE).toBe(`Settings → ${section} → Other computers`);
  });
});

describe('a watch-only phone', () => {
  it('is one the computer said lacks Can start and stop agents; one not yet told is not taken for it', () => {
    expect(watchesOnly({ canRun: false })).toBe(true); expect(watchesOnly({})).toBe(true);
    expect(watchesOnly({ canRun: true })).toBe(false); expect(watchesOnly(null)).toBe(false);
  });
  it('gets no Allow or Deny on any approval, only the words', () => {
    expect(waitingAnswer({ attention: 'Claude needs your permission to use Bash', attentionId: 'a1', engine: 'claude', waitingFor: 'permission' }, { canRun: false, computer: 'here' })).toBe('words');
  });
  it('is told where to allow it, in the settings place the computer names', () => {
    expect(WATCH_ONLY).toBe(`This phone can watch only. Allow it to start and stop agents in ${settingsPlace('devices')} on the computer.`);
  });
  it('has a tab opened before the computer said what it may do mounted again once it may, and only when that changed', () => {
    // A bot's alert opened the app on Bots: mounted as watch-only while unknown, then the computer says it may run agents.
    expect(tabOutdated(false, null)).toBe(false); expect(tabOutdated(false, { canRun: true })).toBe(true);
    // The setting turned off on the computer while the tab shows.
    expect(tabOutdated(true, { canRun: false })).toBe(true); expect(tabOutdated(true, {})).toBe(true);
    // The same answer again (every connection asks) leaves the tab, and what is typed in it, alone.
    expect(tabOutdated(true, { canRun: true })).toBe(false); expect(tabOutdated(false, { canRun: false })).toBe(false);
  });
});

describe('what this phone has read of a bot’s chat (docs/bots.md, section 24)', () => {
  it('keeps a count for each bot on the phone, and reads a broken or missing record as nothing read', async () => {
    const { vi } = await import('vitest'); const { repliesSeen, unreadReplies } = await import('./state');
    const kept = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } });
    try {
      expect(repliesSeen.all()).toEqual({});
      repliesSeen.mark('b1', { since: 'A', count: 2 }); repliesSeen.mark('b2', { since: 'A', count: 1 }); repliesSeen.mark('b1', undefined);
      expect(repliesSeen.all()).toEqual({ b1: { since: 'A', count: 2 }, b2: { since: 'A', count: 1 } });
      expect(unreadReplies({ since: 'A', count: 5 }, repliesSeen.all().b1)).toBe(3);
      // Nothing of the chat is kept: a count and when the count began.
      expect([...kept.keys()]).toEqual(['trace-bot-replies-seen']); expect(kept.get('trace-bot-replies-seen')).toBe('{"b1":{"since":"A","count":2},"b2":{"since":"A","count":1}}');
      kept.set('trace-bot-replies-seen', 'not json'); expect(repliesSeen.all()).toEqual({}); kept.set('trace-bot-replies-seen', '[1]'); expect(repliesSeen.all()).toEqual({});
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('the folder picker on the phone', () => {
  const projects = [{ directory: '/repos/app', name: 'app', open: true }, { directory: '/repos/site', name: 'site', open: false }];
  it('names each project with its full folder and marks the open one', () => {
    expect(folderOptions(projects)).toEqual([{ value: '/repos/app', label: 'app · /repos/app (open project)' }, { value: '/repos/site', label: 'site · /repos/site' }]);
  });
  it('sends no folder while the open project is chosen, so an older flow and an older Trace behave as before', () => {
    expect(chosenFolder(projects, '/repos/app')).toBeUndefined(); expect(chosenFolder(projects, '')).toBeUndefined(); expect(chosenFolder([], '/repos/app')).toBe('/repos/app');
    expect(chosenFolder(projects, '/repos/site')).toBe('/repos/site');
  });
});

describe('Full access on the phone asks first, as the computer does', () => {
  it('asks when a channel is switched to Full access, and not when it already has it or is set to something else', () => {
    expect(needsFullAccessConfirm('full', 'edits')).toBe(true); expect(needsFullAccessConfirm('full', 'ask')).toBe(true); expect(needsFullAccessConfirm('full', undefined)).toBe(true);
    expect(needsFullAccessConfirm('full', 'full')).toBe(false); expect(needsFullAccessConfirm('edits', 'full')).toBe(false); expect(needsFullAccessConfirm('ask', 'edits')).toBe(false); expect(needsFullAccessConfirm(undefined, 'edits')).toBe(false);
  });
  it('says what Full access lets that agent do, in the computer\'s own words', () => {
    expect(fullAccessWords('claude', false)).toContain('Claude never asks'); expect(fullAccessWords('codex', true)).toContain('Codex never asks and runs without a sandbox'); expect(fullAccessWords('gemini', false)).toContain('Gemini never asks'); expect(fullAccessWords('custom', true, 'Aider')).toContain('Aider never asks');
  });
});
describe('a channel\'s facts on its card', () => {
  it('shows the model, the context, and today\'s tokens and cost, and only what there is', () => {
    expect(factWords({ model: 'claude-opus-5-5' }, { tokens: 1200000, cost: 2.5, context: { used: 80000, limit: 200000 } })).toEqual(['Opus 5.5', 'Context 40%', '1.20M tok today', '$2.50']);
    expect(factWords({}, undefined)).toEqual([]); expect(factWords({}, { tokens: 0, cost: null })).toEqual([]); expect(factWords({ model: 'claude-opus-5-5' }, { model: 'gpt-6.1-sol', tokens: 840, cost: 0 })).toEqual(['GPT-6.1 Sol', '840 tok today']);
  });
  it('never guesses a Claude window: no window shows the amount and no meter', () => {
    expect(contextOf({ used: 45000, limit: 0 })).toEqual({ text: 'Context 45k', ratio: null }); expect(contextOf({ used: 0, limit: 0 })).toBeNull(); expect(contextOf(null)).toBeNull(); expect(contextOf(undefined)).toBeNull();
    expect(contextOf({ used: 50, limit: 100 })).toEqual({ text: 'Context 50%', ratio: 0.5 }); expect(contextOf({ used: 300, limit: 100 })?.ratio).toBe(1);
  });
});
describe('what the phone offers for a picture and a duplicate', () => {
  const here = { canRun: true, computer: 'me' };
  it('pastes a picture only into a running Claude Code or Codex terminal of this computer, for a phone that may start agents', () => {
    const terminal = { engine: 'claude' as const, running: true };
    expect(pastesPicture(terminal, here)).toBe(true); expect(pastesPicture({ ...terminal, engine: 'codex' }, here)).toBe(true);
    for (const no of [{ ...terminal, engine: 'gemini' as const }, { ...terminal, engine: 'shell' as const }, { ...terminal, engine: 'custom' as const }, { ...terminal, chat: true as const }, { ...terminal, running: false }, { ...terminal, computer: { id: 'other', name: 'Other' } }]) expect(pastesPicture(no, here)).toBe(false);
    expect(pastesPicture(terminal, { canRun: false, computer: 'me' })).toBe(false); expect(pastesPicture(terminal, null)).toBe(false);
  });
  it('takes only PNG and JPEG pictures of up to 15 MB', () => {
    expect(pictureProblem('image/png', 1000)).toBeNull(); expect(pictureProblem('image/jpeg', PICTURE_LIMIT)).toBeNull();
    expect(pictureProblem('image/gif', 1000)).toMatch(/PNG and JPEG/); expect(pictureProblem('image/heic', 1000)).toMatch(/PNG and JPEG/); expect(pictureProblem('', 1000)).toMatch(/PNG and JPEG/); expect(pictureProblem('image/png', PICTURE_LIMIT + 1)).toMatch(/15 MB/); expect(pictureProblem('image/png', 0)).toMatch(/empty/);
  });
  it('duplicates a channel of this computer, a custom agent\'s only when its agent is known', () => {
    expect(duplicates({ engine: 'claude' }, here)).toBe(true); expect(duplicates({ engine: 'custom', agent: { id: 'aider' } as never }, here)).toBe(true); expect(duplicates({ engine: 'custom' }, here)).toBe(false);
    expect(duplicates({ engine: 'claude' }, { canRun: false, computer: 'me' })).toBe(false); expect(duplicates({ engine: 'claude', computer: { id: 'other', name: 'O' } }, here)).toBe(false);
  });
  it('changes another computer\'s channel only through a Trace that passes it on, and never from a watch-only phone', () => {
    const far = { engine: 'claude' as const, computer: { id: 'other', name: 'O' } };
    expect(changeable({}, here)).toBe(true); expect(changeable(far, here)).toBe(false); expect(changeable(far, { ...here, manages: true })).toBe(true); expect(duplicates(far, { ...here, manages: true })).toBe(true);
    expect(changeable(far, { ...here, canRun: false, manages: true })).toBe(false); expect(changeable({}, null)).toBe(false);
  });
});
describe('finding a conversation in History', () => {
  const items = [{ key: 'a', engine: 'claude' as const, title: 'Fix the login form', folder: 'webapp', modified: '' }, { key: 'b', engine: 'codex' as const, title: 'Refactor billing', folder: 'api', modified: '' }, { key: 'c', engine: 'gemini' as const, title: 'Untitled', folder: 'webapp', modified: '' }];
  it('keeps the conversations holding every word typed, in its title, folder or agent, in any case', () => {
    expect(filterHistory(items, '').map((item) => item.key)).toEqual(['a', 'b', 'c']); expect(filterHistory(items, '   ')).toHaveLength(3);
    expect(filterHistory(items, 'LOGIN').map((item) => item.key)).toEqual(['a']); expect(filterHistory(items, 'webapp').map((item) => item.key)).toEqual(['a', 'c']); expect(filterHistory(items, 'webapp gemini').map((item) => item.key)).toEqual(['c']);
    expect(filterHistory(items, 'claude code').map((item) => item.key)).toEqual(['a']); expect(filterHistory(items, 'nothing like it')).toEqual([]);
  });
});
describe('the moves and the form of a task on the phone', () => {
  const projects = [{ directory: '/work/app', name: 'app', open: true }];
  it('offers every other column, whatever column the task is in', () => {
    for (const status of ['todo', 'working', 'review', 'done'] as const) { const moves = taskMoves(status).map((column) => column.status); expect(moves).toHaveLength(3); expect(moves).not.toContain(status); }
    expect(taskMoves('review').map((column) => column.status)).toEqual(['todo', 'working', 'done']); expect(REVIEW_NOTE).toMatch(/pull request/);
  });
  it('makes a request only from a title and one of the computer\'s projects', () => {
    const form = { title: ' Fix ', details: ' do it ', notes: '', directory: '/work/app', sessionId: '' };
    expect(taskRequest(form, projects)).toEqual({ title: 'Fix', notes: '', details: 'do it', directory: '/work/app', sessionId: null });
    expect(taskRequest({ ...form, id: 'x', sessionId: 's1' }, projects)).toMatchObject({ id: 'x', sessionId: 's1' });
    expect(taskRequest({ ...form, title: '  ' }, projects)).toMatch(/title/); expect(taskRequest({ ...form, directory: '/etc' }, projects)).toMatch(/projects/); expect(taskRequest({ ...form, directory: '' }, projects)).toMatch(/projects/); expect(taskRequest(form, [])).toMatch(/projects/);
    expect(taskRequest({ ...form, title: 'x'.repeat(151) }, projects)).toMatch(/150/); expect(taskRequest({ ...form, details: 'x'.repeat(2001) }, projects)).toMatch(/2,000/);
    expect(taskForm({ id: 't', title: 'T', details: 'd', notes: 'n', directory: '/work/app', sessionId: 's1' })).toEqual({ id: 't', title: 'T', details: 'd', notes: 'n', directory: '/work/app', sessionId: 's1' }); expect(taskForm(undefined, '/work/app')).toEqual({ title: '', details: '', notes: '', directory: '/work/app', sessionId: '' });
  });
});
