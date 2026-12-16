import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BotLearned, botNameWords, botPausedNote, botStateWords, LeaveHandoff, LimitNote, LoadError, SettingResults, settingNumber, withNextStep } from './screens';

describe('what a bot learned, on the phone', () => {
  it('lists it to read, with no buttons, and nothing when there is none', () => {
    const html = renderToStaticMarkup(<BotLearned bot={{ name: 'Ops', learned: [{ kind: 'lesson', status: 'pending', routine: 'Deploy hook', at: '2026-12-07T08:00:00.000Z', text: '<i>Use the branch name.</i>' }, { kind: 'skill', status: 'saved', routine: 'Morning check', at: '2026-12-07T09:00:00.000Z' }] }} />);
    expect(html).toContain('What Ops learned'); expect(html).toContain('2 items · change them on the computer');
    expect(html).toContain('Lesson · Deploy hook'); expect(html).toContain('waiting for you on the computer'); expect(html).toContain('&lt;i&gt;Use the branch name.&lt;/i&gt;');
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
    expect(botPausedNote({ state: 'paused', paused: false, teamPaused: true }, false)).toBe('Its team is paused: it runs nothing and takes no messages. Resume the team on the computer.');
    // Every bot paused is said by the list's own Resume all; a bot at work has nothing to say.
    expect(botPausedNote({ state: 'paused', paused: true }, true)).toBe(''); expect(botPausedNote({ state: 'idle', paused: false }, false)).toBe('');
  });
  it('shows a bot’s team beside its name only when another bot has that name', () => {
    expect(botNameWords({ name: 'Quill', team: 'Academy' })).toBe('Quill · Academy'); expect(botNameWords({ name: 'Vera' })).toBe('Vera');
  });
});
