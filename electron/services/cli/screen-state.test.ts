import { describe, expect, it } from 'vitest';
import { CLAUDE_STARTUP_QUESTION, STARTUP_QUESTIONS } from '../../../shared/start-order';
import { screenState, ScreenWatch } from './screen-state';

describe('reading an agent\'s state from its screen (herdr\'s rules, a subset)', () => {
  it('sees Claude Code\'s approval form after the last rule, its working spinner, and nothing in plain output', () => {
    const form = ['● Bash(rm -rf build)', '────────────────────', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel · Enter to confirm'];
    expect(screenState('claude', form, 'Claude Code')).toEqual({ state: 'blocked', message: 'Do you want to proceed?' });
    expect(screenState('claude', ['output'], '⠂ Fixing tests')).toEqual({ state: 'working' });
    expect(screenState('claude', ['Some reply', '✻ Thinking… (12s · esc to interrupt)'], 'Claude Code')).toEqual({ state: 'working' });
    expect(screenState('claude', ['I can cancel this: esc to cancel and enter to confirm are its keys.', '────', '> '], 'Claude Code')).toEqual({ state: 'unknown' });
  });
  it('sees Codex\'s approval after its last prompt marker, and its title', () => {
    expect(screenState('codex', ['› run the tests', 'Allow command?', '  npm test', 'y/n'], 'codex')).toEqual({ state: 'blocked', message: 'Allow command?' });
    expect(screenState('codex', ['› hi'], 'Action Required · codex')).toEqual({ state: 'blocked', message: 'Codex is waiting for your approval' });
    expect(screenState('codex', ['› hi'], '⠋ codex')).toEqual({ state: 'working' });
    expect(screenState('codex', ['Allow command? was the old wording', '› next question'], 'codex')).toEqual({ state: 'unknown' });
  });
  it('sees the startup questions that Enter or a letter would answer: Claude\'s and Codex\'s folder trust, Codex\'s hook review', () => {
    // As Claude Code 2.1.332 and codex-cli 0.172 drew them (2026-11-25).
    const claudeTrust = ['Accessing workspace:', '/tmp/project', 'Quick safety check: Is this a project you created or one you trust?', 'Security guide', '❯ No, exit', '  Yes, I trust this folder', 'Enter to confirm · Esc to cancel'];
    expect(screenState('claude', claudeTrust, 'Claude Code').state).toBe('blocked');
    const codexTrust = ['Folder access', '/tmp/project', 'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.', '› 1. Trust and continue', '  2. Back to Agent Command Center', 'enter continue · esc back'];
    expect(screenState('codex', codexTrust, 'codex')).toEqual({ state: 'blocked', message: 'Codex asks whether to trust this folder' });
    const hooks = ['Hooks', 'Lifecycle hooks from config and enabled plugins.', '⚠ 1 hook needs review before it can run.', 'Event  Installed  Active  Review  Description', '› SessionStart  1  0  1  When a new session starts', '  SessionEnd  0  0  0  Right before a session ends', 't trust all · enter review · esc close'];
    expect(screenState('codex', hooks, 'codex')).toEqual({ state: 'blocked', message: 'Codex asks you to review a hook before it runs' });
    // The words alone, in a reply, are not a question.
    expect(screenState('codex', ['› explain', 'Press enter review then esc close to leave; trust this folder if you like.'], 'codex').state).toBe('unknown');
  });
  it('reports a change only once it is read twice in a row, and a stale ask once the agent works again', () => {
    const watch = new ScreenWatch();
    expect(watch.push({ state: 'blocked' })).toBeNull(); expect(watch.push({ state: 'blocked' })).toBe('blocked'); expect(watch.push({ state: 'blocked' })).toBeNull();
    expect(watch.push({ state: 'working' })).toBeNull(); expect(watch.push({ state: 'working' })).toBe('resolved');
    // Told by the CLI that it asks (its hook), the next working screen clears that too.
    watch.asked(); watch.push({ state: 'working' }); expect(watch.push({ state: 'working' })).toBe('resolved');
    // A flicker of one reading changes nothing.
    expect(watch.push({ state: 'blocked' })).toBeNull(); expect(watch.push({ state: 'working' })).toBeNull();
  });
  it('says a form it showed is closed only once it reads the idle input box (declined), never on an unknown screen', () => {
    const watch = new ScreenWatch();
    watch.push({ state: 'blocked' }); expect(watch.push({ state: 'blocked' })).toBe('blocked');
    // Unknown may be the same form, wrapped or drawn over: nothing is closed.
    expect(watch.push({ state: 'unknown' })).toBeNull(); expect(watch.push({ state: 'unknown' })).toBeNull();
    expect(watch.push({ state: 'idle' })).toBeNull(); expect(watch.push({ state: 'idle' })).toBe('closed');
    // Told by the hook alone, the screen never read a form: the idle box does not close it.
    const told = new ScreenWatch(); told.asked(); told.push({ state: 'idle' }); expect(told.push({ state: 'idle' })).toBeNull();
    // One reading of a form after the hook is not enough either; two are.
    const once = new ScreenWatch(); once.asked(); once.push({ state: 'blocked' }); once.push({ state: 'idle' }); expect(once.push({ state: 'idle' })).toBeNull();
    const twice = new ScreenWatch(); twice.asked(); twice.push({ state: 'blocked' }); twice.push({ state: 'blocked' }); twice.push({ state: 'idle' }); expect(twice.push({ state: 'idle' })).toBe('closed');
    // An earlier form, then a screen it cannot read, then a question only a hook announced: the idle box closes nothing.
    const later = new ScreenWatch(); later.push({ state: 'blocked' }); later.push({ state: 'blocked' }); later.push({ state: 'unknown' }); later.push({ state: 'unknown' });
    later.asked(); later.push({ state: 'idle' }); expect(later.push({ state: 'idle' })).toBeNull();
    // A hook told while the form it read still shows keeps it: declined, the idle box closes it.
    const same = new ScreenWatch(); same.push({ state: 'blocked' }); same.push({ state: 'blocked' }); same.asked(); same.push({ state: 'idle' }); expect(same.push({ state: 'idle' })).toBe('closed');
    // A resize or a switch of screen buffer forgets the form, so a footer it wrapped, then the idle box, closes nothing.
    const wrapped = new ScreenWatch(); wrapped.push({ state: 'blocked' }); wrapped.push({ state: 'blocked' }); wrapped.forget(); wrapped.push({ state: 'unknown' }); wrapped.push({ state: 'unknown' }); wrapped.push({ state: 'idle' }); expect(wrapped.push({ state: 'idle' })).toBeNull();
    const resized = new ScreenWatch(); resized.push({ state: 'blocked' }); resized.push({ state: 'blocked' }); resized.forget(); resized.push({ state: 'idle' }); expect(resized.push({ state: 'idle' })).toBeNull();
  });
  it('reads the idle input box strictly, as Claude Code 2.1.339 and codex-cli 0.174 draw it, and a form or a wrapped one as no idle box', () => {
    const rule = (width: number) => '─'.repeat(width);
    const claude = ['', ' ▐▛███▛█   Claude Code v2.1.339', '', '   ◐ medium · /effort', rule(100), '❯\u00a0Try "fix lint errors"', rule(100), '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents'];
    expect(screenState('claude', claude, 'Claude Code')).toEqual({ state: 'idle' });
    expect(screenState('claude', ['   ◐ medium · /effort', rule(28), '❯ Try "refactor <filepath>"', rule(28), '  ⏵⏵ auto mode on · ← for…'], 'Claude Code').state).toBe('idle');
    const codex = ['  >_ OpenAI Codex (v0.174.0)', rule(40), '› Ask Codex to do anything', rule(40), '  GPT-6.2-Sol medium ·', '  ~\Claude\Projects\fix1631', '  ← for agents                 ⚠ 4 · f2'];
    expect(screenState('codex', codex, 'codex').state).toBe('idle');
    // A Claude form whose footer a narrow screen wrapped (40 columns): neither blocked nor idle.
    const wrapped = [rule(40), ' Do you want to run npm test?', ' ❯ 1. Yes', '   2. No', ' Enter to select · Tab/Arrow keys to', ' navigate · Esc to cancel'];
    expect(screenState('claude', wrapped, 'Claude Code').state).toBe('unknown');
    // The input box above an open form, or a form's text answer ("Other") with its own footer: not idle.
    expect(screenState('claude', [rule(80), '❯ ', rule(80), ' Which one?', ' ❯ 1. A', '   2. B', '   3. Other', ' Enter to submit'], 'Claude Code').state).toBe('unknown');
    expect(screenState('claude', [rule(80), ' Which one?', '   1. A', '   2. B', ' ❯ 3. Other: the second, with tests', rule(80), ' Enter to submit · Esc to go back'], 'Claude Code').state).toBe('unknown');
    // A form drawn above the box, with no rule of its own: not idle.
    expect(screenState('claude', [' Do you want to run npm test?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel · Enter to confirm', rule(80), '❯ ', rule(80), '  ? for shortcuts'], 'Claude Code').state).toBe('unknown');
    expect(screenState('codex', ['Allow command?', '  1. Yes', '  2. No', rule(80), '› ', rule(80), '  ? for shortcuts'], 'codex').state).toBe('unknown');
    // The prompt history line Codex keeps above its form is no input box.
    expect(screenState('codex', ['› run the tests', 'Allow command npm test', '  1. Yes', '  2. No'], 'codex').state).toBe('unknown');
  });
  it('reads the questions Claude Code 2.1.354 asks as it starts as asking, so no request is typed into them', () => {
    const rule = '─'.repeat(100);
    const browser = [rule, '  Claude in Chrome extension detected', '', '  Claude will use your Chrome browser by default — navigating sites, filling forms, and capturing', '  screenshots in your existing session.', '', '  ❯ No, keep browser tools off', '    Yes, use my browser', '', '  enter to confirm · esc to keep browser tools off'];
    const compact = [' ▐▛███▛█   Claude Code v2.1.354', rule, '  Autocompact now defaults to 400k tokens', '', '  ❯ Apply (all models)', '    Apply (Haiku 5.5 only)', '    Keep 1M', '', '  enter to confirm · esc to close', ''];
    for (const screen of [browser, compact]) expect(screenState('claude', screen, '✳ Claude Code')).toEqual({ state: 'blocked', message: CLAUDE_STARTUP_QUESTION });
    expect(STARTUP_QUESTIONS).toContain(CLAUDE_STARTUP_QUESTION);
    // The same words in a reply above the input box, or with no choice under the last rule, ask nothing.
    expect(screenState('claude', ['  ❯ Apply', '  enter to confirm · esc to close', rule, '❯ ', rule, '  ? for shortcuts'], 'Claude Code').state).not.toBe('blocked');
    expect(screenState('claude', ['  ❯ Apply', rule, '  enter to confirm · esc to close'], 'Claude Code').state).not.toBe('blocked');
  });
  it('reads the approval form Claude Code 2.1.354 draws, and that it is over once declined', () => {
    const rule = '─'.repeat(100); const dashes = '╌'.repeat(100);
    const form = ['❯ Run touch made-1.txt', '  ⎿  $ touch made-1.txt', rule, ' Bash command', ' Create empty file made-1.txt', dashes, ' touch made-1.txt', dashes, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to project from this', '      project', '   3. Yes, and switch to auto mode · auto mode handles these prompts for you', '   4. No', '', ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'];
    expect(screenState('claude', form, '✳ Touch made-1.txt')).toEqual({ state: 'blocked', message: 'Do you want to proceed?' });
    const declined = ['  ⎿  Interrupted · What should Claude do instead?', rule, '❯ ', rule, '  ⏸ manual mode on · ? for shortcuts'];
    const watch = new ScreenWatch(); for (const screen of [form, form, declined]) watch.push(screenState('claude', screen, '✳ Touch')); expect(watch.push(screenState('claude', declined, '✳ Touch'))).toBe('closed');
    // The words in a reply, above the input box, ask nothing.
    expect(screenState('claude', [...form.slice(8), rule, '❯ ', rule, '  ? for shortcuts'], 'Claude Code').state).not.toBe('blocked');
  });
  it('reads the input box codex-cli 0.172.0 draws without rules once a declined command is gone', () => {
    const after = ['  GPT-6.1-Sol low · ~/project', '  · Touch made-1.txt', '  ← for agents · ? for shortcuts        ⚠ 3 warnings · f2 to view'];
    const declined = ['✗ You canceled the request to run touch made-1.txt', '• Exited (status 1) touch made-1.txt', '  └ (no output)', '■ Conversation interrupted - use /feedback if something went wrong', '⚠ weekly limit: 13% left · /status', '', '› Ask Codex to do anything', '', ...after];
    expect(screenState('codex', declined, 'project').state).toBe('idle');
    const form = ['› Run touch made-1.txt', '  Would you like to run the following command?', '  $ touch made-1.txt', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '  Press enter to confirm or esc to cancel'];
    expect(screenState('codex', form, 'project').state).toBe('blocked');
    const watch = new ScreenWatch(); for (const screen of [form, form, declined]) watch.push(screenState('codex', screen, 'project')); expect(watch.push(screenState('codex', declined, 'project'))).toBe('closed');
    // Something typed there, a form drawn above it, or at work: not idle.
    expect(screenState('codex', ['› Ask Codex to do anything else', ...after], 'project').state).toBe('unknown');
    expect(screenState('codex', ['  Press enter to confirm or esc to cancel', '› Ask Codex to do anything', ...after], 'project').state).not.toBe('idle');
    expect(screenState('codex', ['› Ask Codex to do anything', ...after], '⠙ project').state).toBe('working');
  });
  it('says when the agent starts working, and when a working screen settles, each once it is read twice (1.43.0)', () => {
    const watch = new ScreenWatch();
    expect(watch.push({ state: 'working' })).toBeNull(); expect(watch.push({ state: 'working' })).toBe('working');
    expect(watch.push({ state: 'unknown' })).toBeNull(); expect(watch.push({ state: 'unknown' })).toBe('settled');
    // Settled once: more quiet readings say nothing; a blocked one after work is a question, not an end.
    expect(watch.push({ state: 'unknown' })).toBeNull();
    watch.push({ state: 'working' }); watch.push({ state: 'working' }); watch.push({ state: 'blocked' }); expect(watch.push({ state: 'blocked' })).toBe('blocked');
  });
});
