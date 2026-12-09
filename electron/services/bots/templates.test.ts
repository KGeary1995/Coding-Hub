import { describe, expect, it } from 'vitest';
import { BOT_TEMPLATES, defaultEngine, fromTemplate, stepProblem, templateAnswers, templateTarget, wizardSteps, type BotTemplateId, type TemplateAnswers } from '../../../shared/bot-templates';
import { parseCron } from '../../../shared/cron';
import { botInputSchema, routineInputSchema } from './store';

const answers = (id: BotTemplateId, change: Partial<TemplateAnswers> = {}) => templateAnswers(id, { timezone: 'Europe/London', engine: { engine: 'claude', model: '' }, directory: '/work/app', repo: 'octo/app', ...change });

describe('bot templates', () => {
  it.each(BOT_TEMPLATES.map((template) => [template.id]))('%s makes a bot and routines the host accepts', (id) => {
    const made = fromTemplate(id as BotTemplateId, answers(id as BotTemplateId));
    expect(botInputSchema.safeParse(made.bot).success).toBe(true);
    for (const routine of made.routines) expect(routineInputSchema.safeParse(routine).success).toBe(true);
    expect(made.bot.permissions).toBe('edits'); expect(made.bot.routineLevel).toBe('ask');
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
    expect(templateTarget('fresh', 'gemini')).toBe('task'); expect(templateTarget('chat', 'gemini')).toBe('task');
    const custom = fromTemplate('pr-reviewer', answers('pr-reviewer', { engine: { engine: 'custom', agent: 'hermes', model: '' } }));
    expect(custom.routines[0].target).toBe('chat'); expect(botInputSchema.safeParse(custom.bot).success).toBe(true);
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
