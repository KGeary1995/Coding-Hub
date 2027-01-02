import { describe, expect, it } from 'vitest';
import { allowanceNote, allowedCommands, BOT_TEMPLATES, botTemplate, commandWords, defaultEngine, fromTemplate, readsBoard, routineAllowance, routineMay, stepProblem, templateAnswers, templateTarget, wizardSteps, type BotTemplateId, type TemplateAnswers } from '../../../shared/bot-templates';
import { parseCron } from '../../../shared/cron';
import { botInputSchema, routineInputSchema } from './store';
import { notifyPolicySchema } from './extra';

const answers = (id: BotTemplateId, change: Partial<TemplateAnswers> = {}) => templateAnswers(id, { timezone: 'Europe/London', engine: { engine: 'claude', model: '' }, directory: '/work/app', repo: 'octo/app', ...change });

describe('bot templates', () => {
  it.each(BOT_TEMPLATES.map((template) => [template.id]))('%s makes a bot and routines the host accepts', (id) => {
    const made = fromTemplate(id as BotTemplateId, answers(id as BotTemplateId));
    expect(botInputSchema.safeParse(made.bot).success).toBe(true);
    for (const routine of made.routines) expect(routineInputSchema.safeParse(routine).success).toBe(true);
    expect(made.bot.permissions).toBe('ask'); expect(made.bot.routineLevel).toBe('ask');
    // Allow edits only when the person chose it on the wizard's Name and agent screen.
    expect(fromTemplate(id as BotTemplateId, answers(id as BotTemplateId, { permissions: 'edits' })).bot.permissions).toBe('edits');
    // Its instructions, a routine's and the first run's line stay within what the host takes (20,000; 4,000; 500).
    const template = BOT_TEMPLATES.find((item) => item.id === id)!; expect((template.firstRun ?? '').length).toBeLessThanOrEqual(500);
  });

  it('applies the folder, repository, events and time', () => {
    const review = fromTemplate('pr-reviewer', answers('pr-reviewer', { repo: ' octo/web ', events: ['pr-opened'] }));
    expect(review.bot.folder).toEqual({ kind: 'project', directory: '/work/app' });
    expect(review.routines[0]).toMatchObject({ target: 'fresh', trigger: { kind: 'github', repos: ['octo/web'], events: ['pr-opened'] } });
    const standup = fromTemplate('daily-standup', answers('daily-standup', { time: '08:30', timezone: 'America/New_York' }));
    expect(standup.routines[0].trigger).toEqual({ kind: 'schedule', cron: '30 8 * * 1-5', timezone: 'America/New_York' });
    const weekly = fromTemplate('dependency-check', answers('dependency-check')).routines[0].trigger;
    expect(weekly).toEqual({ kind: 'schedule', cron: '0 10 * * 1', timezone: 'Europe/London' }); expect(parseCron((weekly as { cron: string }).cron)).toBeTruthy();
  });

  it('tells every standup and only important things of the others (section 14), one choice per routine', () => {
    for (const template of BOT_TEMPLATES) { const made = fromTemplate(template.id, answers(template.id)); expect(made.notify).toHaveLength(made.routines.length); expect(made.notify.every((policy) => notifyPolicySchema.safeParse(policy).success)).toBe(true); }
    expect(fromTemplate('daily-standup', answers('daily-standup')).notify).toEqual(['always']);
    for (const id of ['pr-reviewer', 'issue-triager', 'checks-explainer', 'dependency-check'] as const) expect(fromTemplate(id, answers(id)).notify).toEqual(['important']);
  });

  it('starts from the template’s own answers', () => {
    expect(answers('daily-standup')).toMatchObject({ time: '09:00', events: [], name: 'Standup' });
    expect(answers('pr-reviewer').events).toEqual(['pr-opened', 'pr-updated']);
    expect(answers('checks-explainer').events).toEqual(['checks-failed']);
    expect(answers('dependency-check').time).toBe('10:00');
  });

  it('gives the Assistant its own folder and no routine', () => {
    const made = fromTemplate('assistant', answers('assistant'));
    expect(made.bot.folder).toEqual({ kind: 'own' }); expect(made.routines).toEqual([]);
  });

  it('runs a routine where the agent can', () => {
    expect(templateTarget('fresh', 'claude')).toBe('fresh'); expect(templateTarget('fresh', 'custom')).toBe('chat');
    expect(templateTarget('fresh', 'gemini')).toBe('chat'); expect(templateTarget('chat', 'gemini')).toBe('chat'); expect(templateTarget('task', 'gemini')).toBe('task');
    const custom = fromTemplate('pr-reviewer', answers('pr-reviewer', { engine: { engine: 'custom', agent: 'hermes', model: '' } }));
    expect(custom.routines[0].target).toBe('chat'); expect(botInputSchema.safeParse(custom.bot).success).toBe(true);
  });
});

describe('what a template’s run on its own may do', () => {
  it('gives each routine its own read-only commands while its instruction is the template’s', () => {
    const review = fromTemplate('pr-reviewer', answers('pr-reviewer')).routines[0];
    expect(routineAllowance(review)).toContain('Bash(gh pr diff:*)');
    expect(routineAllowance({ ...review, instruction: `  ${review.instruction}
` })).toContain('Bash(gh pr view:*)');
    expect(routineAllowance({ ...review, instruction: `${review.instruction} Then push a fix.` })).toEqual([]);
    expect(routineAllowance({ ...review, trigger: { kind: 'webhook' } })).toEqual([]);
    expect(routineAllowance(fromTemplate('dependency-check', answers('dependency-check')).routines[0])).toContain('Bash(npm audit)');
    expect(routineAllowance(fromTemplate('checks-explainer', answers('checks-explainer')).routines[0])).toEqual([]);
  });
  it('lets a Daily standup read releases, shared memory and the board, one made by an earlier Trace too, and no other routine', () => {
    const standup = fromTemplate('daily-standup', answers('daily-standup')).routines[0];
    const older = { ...standup, instruction: 'Sum up the last working day in this project in at most 10 lines: commits, pull requests opened and merged, checks that are failing, and tasks on the Tasks board that wait in review or are blocked, if you can see the board. End with what needs the person today.' };
    for (const routine of [standup, older]) { expect(routineAllowance(routine)).toEqual(expect.arrayContaining(['Bash(gh release list:*)', 'mcp__coding-hub-memory__read_memory', 'mcp__coding-hub-memory__list_open_items'])); expect(readsBoard(routine)).toBe(true); }
    expect(standup.instruction).not.toBe(older.instruction); expect(readsBoard({ ...older, instruction: `${older.instruction} Then push.` })).toBe(false); expect(readsBoard({ ...standup, trigger: { kind: 'webhook' } })).toBe(false);
    expect(BOT_TEMPLATES.filter((template) => template.routine?.board).map((template) => template.id)).toEqual(['daily-standup']);
  });
  it('tells a run on its own what it may run, and to run each command alone', () => {
    const note = allowanceNote(['Bash(gh pr list:*)', 'Bash(npm audit)', 'mcp__coding-hub-memory__read_memory']);
    expect(note).toContain('you may run only these: `gh pr list`, `npm audit` (exactly so). Run one command at a time'); expect(note).toContain('shared memory, when you have them: `read_memory`.');
    expect(allowanceNote(['Bash(npm audit)'])).not.toContain('shared memory');
    // gh's limits, told only where it has gh; the repositories its routine watches are named, as a pull request's number alone is the folder's own.
    expect(note).toContain('`gh` only for this project’s own repository: name none, give no web address'); expect(allowanceNote(['Bash(npm audit)'])).not.toContain('own repository'); expect(allowanceNote(['Bash(npm audit)'], ['app/web'])).not.toContain('app/web');
    expect(note).toContain('Run `gh` in the folder you start in: it is refused in any other.'); expect(allowanceNote(['Bash(npm audit)'])).not.toContain('you start in');
    const watching = allowanceNote(['Bash(gh pr diff:*)'], ['app/web', 'app/api']); expect(watching).toContain('the ones this routine watches (`app/web`, `app/api`, each named with `-R owner/name` after the command)'); expect(watching).not.toContain('name none');
  });
  it('never allows a command that writes, publishes or runs anything else', () => {
    for (const template of BOT_TEMPLATES) for (const rule of template.routine?.allow ?? []) {
      if (['mcp__coding-hub-memory__read_memory', 'mcp__coding-hub-memory__list_open_items'].includes(rule)) continue;
      expect(rule).toMatch(/^Bash\((gh (pr (list|view|diff|checks)|issue (list|view)|run list|release list):\*|npm (outdated|audit)( --[a-z=-]+)?)\)$/);
    }
    expect(allowedCommands(['Bash(gh pr diff:*)', 'Bash(npm audit --json)'])).toEqual(['gh pr diff', 'npm audit --json']);
  });
  it('runs a Codex bot’s routine that needs gh or npm in its chat, since its read-only runs have no network', () => {
    const codex = { engine: { engine: 'codex' as const, model: '' } };
    expect(fromTemplate('daily-standup', answers('daily-standup', codex)).routines[0].target).toBe('chat');
    expect(fromTemplate('daily-standup', answers('daily-standup')).routines[0].target).toBe('fresh');
  });
  it('says what a template routine’s commands read in plain words, each template’s list included', () => {
    expect(commandWords(botTemplate('daily-standup').routine!.allow)).toBe('read pull requests, check runs and releases on GitHub and read this project’s shared memory');
    expect(commandWords(botTemplate('issue-triager').routine!.allow)).toBe('read issues on GitHub');
    expect(commandWords(botTemplate('dependency-check').routine!.allow)).toBe('check dependencies');
    expect(commandWords(['Bash(make lint)'])).toBe('run make lint');
  });
  it('says a run on its own declines rather than asks', () => {
    expect(routineMay('fresh', 'claude', ['Bash(gh pr list:*)', 'Bash(npm audit)', 'Bash(npm audit --json)'])).toBe('On its own it reads and reports. It may read pull requests on GitHub and check dependencies without asking; anything else that would need your approval is declined, as no one is there to ask.');
    expect(routineMay('fresh', 'codex', [])).toMatch(/^On its own it reads and reports\. Anything that would need your approval is declined/);
    for (const [target, engine] of [['fresh', 'claude'], ['chat', 'codex'], ['task', 'gemini']] as const) expect(routineMay(target, engine, [], true)).toBe(`${routineMay(target, engine, [])} Trace gives it this project’s open tasks.`);
    expect(routineMay('chat', 'claude', [])).toBe('Its routine runs in its chat, where it asks you before doing more than reading.'); expect(routineMay('task', 'gemini', [])).toBe('Each run opens a new channel, which asks you before doing more than reading.');
  });
});

describe('the wizard’s steps', () => {
  it('starts on Claude Code, or the first engine used and installed here', () => {
    const on = { claude: true, codex: true, gemini: true };
    expect(defaultEngine(on, null)).toEqual({ engine: 'claude', model: '' });
    expect(defaultEngine({ ...on, claude: false }, null).engine).toBe('codex');
    expect(defaultEngine(on, [{ provider: 'claude', installed: false }, { provider: 'codex', installed: false }, { provider: 'gemini', installed: true }]).engine).toBe('gemini');
    expect(defaultEngine(on, []).engine).toBe('claude');
  });
  it('asks for a project and details only when the template has a routine', () => {
    expect(wizardSteps(null)).toEqual(['template']);
    expect(wizardSteps('pr-reviewer')).toEqual(['template', 'project', 'details', 'look', 'review']);
    expect(wizardSteps('assistant')).toEqual(['template', 'look', 'review']);
  });
  it('says what is missing before going on', () => {
    expect(stepProblem('template', null, answers('assistant'))).toMatch(/Choose what/);
    expect(stepProblem('project', 'pr-reviewer', answers('pr-reviewer', { directory: null }))).toMatch(/project folder/);
    expect(stepProblem('details', 'pr-reviewer', answers('pr-reviewer', { repo: 'not a repo' }))).toMatch(/owner\/name/);
    expect(stepProblem('details', 'pr-reviewer', answers('pr-reviewer', { events: [] }))).toMatch(/event/);
    expect(stepProblem('details', 'pr-reviewer', answers('pr-reviewer'))).toBeNull();
    expect(stepProblem('details', 'daily-standup', answers('daily-standup', { time: '' }))).toMatch(/time/);
    expect(stepProblem('look', 'assistant', answers('assistant', { name: '  ' }))).toMatch(/name/);
    expect(stepProblem('review', 'assistant', answers('assistant'))).toBeNull();
  });
});
