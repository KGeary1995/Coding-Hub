import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BOT_KEY_OVERLAYS, BotSheet, listWords, newBotKey, PAUSED_ALL_RUN, SheetHead, tokenWords, WEBHOOK_WORDS, BotAvatar, BotEditor, cancelSheet, closedSheet, reveal, useLostBotWarning, botForm, copyOf, botProblem, botSave, LearnedList, NEW_BOT, NEW_ROUTINE, RESULT_TONE, RoutineEditor, routineProblem, routineSave, runName, RunsList, SkillOfferEditor, triggerWords, learnedSkillChange, within, PAUSED_NOTE, pausedNote, TEAM_PAUSED_NOTE } from './BotsPanel';
import type { BotLearningView } from '../../shared/bot-learning';
import { besideWarning } from '../state/bot-store';
import { BotAgentField, BotModelField, PickList } from './BotPickers';
import { GEMINI_NOTE } from './bots/BotDialogs';
import { appChoices } from '../../shared/bot-pickers';
import { BotWizard, firstRunAfter, firstRunWords, WizardReview } from './BotWizard';
import { fromTemplate, templateAnswers } from '../../shared/bot-templates';
import type { BotRun, BotView } from '../../shared/bots';
import { approvalWait, BotChannelsField, BotHandoffField, BotSendField } from './BotLinks';

describe('the Bots page', () => {
  it('says each trigger in words', () => {
    expect(triggerWords({ trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' } })).toBe('Weekdays at 08:00 (London time)'); expect(triggerWords({ trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' } }, 'Europe/London')).toBe('Weekdays at 08:00');
    expect(triggerWords({ trigger: { kind: 'github', repos: ['o/r'], events: ['checks-failed'] } })).toBe('GitHub o/r: checks fail on a pull request');
    expect(triggerWords({ trigger: { kind: 'webhook' } })).toBe('When another program asks (webhook)');
  });

  it('draws an initial on its colour, or the picture, never markup from the name', () => {
    expect(renderToStaticMarkup(<BotAvatar bot={{ name: '<b>ops', avatar: { kind: 'initial', color: '#4f8cff' } }} />)).toContain('&lt;');
    // Its colour is a token's class, not a colour written in the markup (docs/design/midnight/README.md, section 8).
    const violet = renderToStaticMarkup(<BotAvatar bot={{ name: 'Ops', avatar: { kind: 'initial', color: '#7c5cff' } }} />);
    expect(violet).toContain('class="bot-avatar bot-tone-1"'); expect(violet).not.toContain('background');
    expect(renderToStaticMarkup(<BotAvatar bot={{ name: 'Ops', avatar: { kind: 'image', data: 'data:image/png;base64,iVBORw0KGgo=' } }} />)).toMatch(/<img[^>]*src="data:image\/png;base64,iVBORw0KGgo="/);
  });

  it('shows the schedule in words with its next times, and offers each agent only the places its routines can run', () => {
    const targets = (html: string) => html.match(/aria-label="Routine target"[\s\S]*?<\/select>/)![0];
    const custom = renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), timezone: 'UTC' }} engine="custom" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(custom).toContain('Weekdays at 08:00, UTC. Next:'); expect(targets(custom)).toContain('As a task'); expect(targets(custom)).not.toContain('On its own');
    // A Gemini CLI bot's run in its chat or as a task: Trace has no run on its own for it.
    const gemini = renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), target: 'task' }} engine="gemini" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(targets(gemini).match(/<option/g)).toHaveLength(2); expect(targets(gemini)).not.toContain('On its own'); expect(gemini).not.toMatch(/<select[^>]*aria-label="Routine target"[^>]*disabled=""/); expect(gemini).toContain('on the Tasks board');
    expect(targets(renderToStaticMarkup(<RoutineEditor form={NEW_ROUTINE()} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).match(/<option/g)).toHaveLength(3);
    expect(renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), pick: null, cron: '0 8 * *' }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('Use a five-field cron');
  });

  it('offers Tell me with its three choices, Important things first, and says what each tells', () => {
    const editor = (notify: 'important' | 'always' | 'never') => renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), notify }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const select = editor('important').match(/aria-label="Routine tell me"[\s\S]*?<\/select>/)![0];
    expect([...select.matchAll(/<option[^>]*>([^<]*)</g)].map((match) => match[1])).toEqual(['Important things', 'Every run', 'Never']); expect(NEW_ROUTINE().notify).toBe('important');
    expect(editor('important')).toContain('when a run flags something for you, fails, is blocked or had an approval declined');
    expect(editor('always')).toContain('Each run’s summary'); expect(editor('never')).toContain('its runs are only on this page');
  });

  it('sends a routine’s Tell me choice only when it changed, and a new routine’s only when it is not the default', () => {
    const id = '44444444-4444-4444-8444-444444444444'; const bot = '55555555-5555-4555-8555-555555555555';
    expect(routineSave(bot, NEW_ROUTINE(), 'claude')).not.toHaveProperty('notify'); expect(routineSave(bot, { ...NEW_ROUTINE(), notify: 'always' }, 'claude')).toMatchObject({ notify: 'always' });
    const opened = { ...NEW_ROUTINE(), id, notify: 'always' as const, notifyWas: 'always' as const };
    expect(routineSave(bot, opened, 'claude')).not.toHaveProperty('notify'); expect(routineSave(bot, { ...opened, notify: 'important' }, 'claude')).toMatchObject({ action: 'bot-routine-save', botId: bot, notify: 'important', routine: { id } });
    // A place the agent lacks becomes the first it has.
    expect(routineSave(bot, { ...NEW_ROUTINE(), target: 'fresh' }, 'gemini').routine.target).toBe('chat'); expect(routineSave(bot, { ...NEW_ROUTINE(), target: 'task' }, 'gemini').routine.target).toBe('task');
  });

  it('shows a webhook routine’s address on this computer, and why it is not taken there', () => {
    const form = { ...NEW_ROUTINE(), id: '44444444-4444-4444-8444-444444444444', kind: 'webhook' as const };
    expect(renderToStaticMarkup(<RoutineEditor form={form} engine="claude" hook={{ url: 'http://127.0.0.1:47824', error: null }} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('<code>http://127.0.0.1:47824/api/bot-hook/44444444-4444-4444-8444-444444444444</code>');
    expect(renderToStaticMarkup(<RoutineEditor form={form} engine="claude" hook={{ url: null, error: 'Port 47824 on this computer is in use by another program.' }} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toContain('in use by another program');
  });

  it('never offers routines more permission than the bot', () => {
    const html = renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), permissions: 'edits' }} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const routines = html.match(/aria-label="Routine permission"[\s\S]*?<\/select>/)![0];
    expect(routines).toContain('Allow edits'); expect(routines).not.toContain('Full access');
  });

  it('offers Claude Code and Codex bots the switch for Claude.ai connectors and plugins, off unless turned on, and no other agent', () => {
    const editor = (form: Parameters<typeof BotEditor>[0]['form']) => renderToStaticMarkup(<BotEditor form={form} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const off = editor(NEW_BOT()); expect(off).toContain('Use my Claude.ai connectors and plugins too'); expect(off).toContain('Off: this bot uses only the skills and apps you give it here.'); expect(off).not.toMatch(/type="checkbox" checked=""[^>]*\/>Use my Claude/);
    expect(editor({ ...NEW_BOT(), outside: true })).toMatch(/type="checkbox" checked=""[^>]*\/>Use my Claude/);
    expect(editor({ ...NEW_BOT(), engine: { engine: 'custom', agent: 'hermes', model: '' } })).not.toContain('Use my Claude.ai connectors');
    // A Claude Code bot chooses its Claude account, Default first; no other agent has one.
    expect(off).toMatch(/aria-label="Bot Claude account"[^>]*><option value="" selected="">Default account \(the CLI’s own sign-in\)/); expect(editor({ ...NEW_BOT(), engine: { engine: 'codex', model: '' } })).not.toContain('Bot Claude account');
  });

  it('groups a picker’s choices as Settings → Tools does, the bot’s agent’s groups first', () => {
    const choices = [{ key: 'a', name: 'From Claude', detail: '', where: '', origin: 'claude-computer' as const, value: 1 }, { key: 'b', name: 'From Codex', detail: '', where: '', origin: 'codex-computer' as const, value: 2 }];
    const html = renderToStaticMarkup(<PickList label="Skills" find="Find" loaded={{ state: 'ready', inventory: { servers: [], extensions: [], warnings: [] } }} choices={choices} empty="" full={null} note="" engine="codex" onPick={() => {}} onClose={() => {}} />);
    expect(html.indexOf('Codex: this computer')).toBeGreaterThan(-1); expect(html.indexOf('Codex: this computer')).toBeLessThan(html.indexOf('This computer (Claude Code)'));
    expect(html).toContain('<details'); expect(html).toContain('<span class="tr-sr-only">1 item</span>');
  });

  it('lists what a bot learned with its kind, run and date, and the buttons each state allows', () => {
    const run = { id: '55555555-5555-4555-8555-555555555555', at: '2026-12-07T08:00:00.000Z' }; const skill = { name: 'Morning check', description: 'How Ops does it.', instructions: 'Check the board.' };
    const view: BotLearningView = { on: true, items: [
      { id: 'a', kind: 'lesson', status: 'saved', routineId: 'r', routine: 'Morning check', run, at: '2026-12-07T08:01:00.000Z', text: 'Wait for CI.' },
      { id: 'b', kind: 'lesson', status: 'pending', routineId: 'r', routine: 'Deploy hook', run, at: '2026-12-07T08:02:00.000Z', text: '<b>Use the branch name.</b>' },
      { id: 'c', kind: 'skill', status: 'offered', routineId: 'r', routine: 'Morning check', run, at: '2026-12-07T08:03:00.000Z', text: skill.instructions, skill },
      { id: 'd', kind: 'skill', status: 'undone', routineId: 'r', routine: 'Morning check', run: null, at: '2026-12-07T08:04:00.000Z', text: skill.instructions, skill },
    ] };
    const html = renderToStaticMarkup(<LearnedList name="Ops" view={view} busy={false} onSwitch={() => {}} onApprove={() => {}} onDismiss={() => {}} onUndo={() => {}} onReview={() => {}} />);
    expect(html).toContain('aria-label="What Ops learned"'); expect(html).toMatch(/<input type="checkbox" checked=""\/>Learn from runs/);
    const rows = html.split('<li').slice(1);
    // What waits comes first and whole; then the lessons in effect, folded, and the undone ones in a closed part.
    expect(rows[0]).toContain('Skill · Morning check'); expect(rows[0]).toContain('Offered'); expect(rows[0]).toContain('>Review skill<'); expect(rows[0]).toContain('>Dismiss<');
    // Learned text is shown as text, never as markup.
    expect(rows[1]).toContain('Waiting for you'); expect(rows[1]).toContain('&lt;b&gt;Use the branch name.&lt;/b&gt;'); expect(rows[1]).toContain('>Approve<'); expect(rows[1]).toContain('>Dismiss<'); expect(rows[1]).not.toContain('>Undo<'); expect(rows[1]).toContain('1 lesson, learned ');
    expect(rows[2]).toContain('<summary><span>Wait for CI.</span></summary>'); expect(rows[2]).toContain('Lesson · Morning check'); expect(rows[2]).toContain('from the run of'); expect(rows[2]).toContain('>Undo<'); expect(rows[2]).not.toContain('Approve'); expect(rows[2]).toContain('<details class="learned-part"><summary><span>Undone (1)</span>');
    expect(rows[3]).toContain('Skill: Morning check'); expect(rows[3]).toContain('Check the board.'); expect(rows[3]).not.toContain('<button');
    expect(renderToStaticMarkup(<LearnedList name="Ops" view={{ on: false, items: [] }} busy={false} onSwitch={() => {}} onApprove={() => {}} onDismiss={() => {}} onUndo={() => {}} onReview={() => {}} />)).toMatch(/<input type="checkbox"\/>Learn from runs[\s\S]*Nothing learned yet\./);
  });

  // The offer itself is on the page's Memory (bots/BotTeams.test.tsx): the cards that carried it are gone (bot teams, stage 1).
  it('shows an offered skill’s full text to edit before saving', () => {
    const skill = { name: 'Morning check', description: 'How Ops does “Morning check”.', instructions: 'Check the board.\n\nWhat earlier runs taught:\n- Wait for CI.' };
    const html = renderToStaticMarkup(<SkillOfferEditor name="Ops" routine="Morning check" skill={skill} setSkill={() => {}} busy={false} onSave={() => {}} onDismiss={() => {}} onCancel={() => {}} />);
    expect(html).toContain('Save how Ops does “Morning check” as a skill?'); expect(html).toContain('What earlier runs taught:\n- Wait for CI.</textarea>'); expect(html).toContain('>Save skill<');
  });

  it('chooses a bot’s model by name from its agent’s list, with the agent’s default first and a typed ID as the way out', () => {
    const html = renderToStaticMarkup(<BotEditor form={NEW_BOT()} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const model = html.match(/aria-label="Bot model"[\s\S]*?<\/select>/)![0];
    expect(model).toMatch(/<option value="" selected="">The agent’s default<\/option><option value="claude-[a-z0-9-]+">[A-Z]/); expect(model).toContain('Another model…');
    expect(html).toContain('Choose a skill'); expect(html).toContain('Write your own'); expect(html).toContain('Choose an app'); expect(html).toContain('Add by address');
    // A list read from the CLI says it is loading until it comes; a saved ID not listed shows in the ID field.
    expect(renderToStaticMarkup(<BotModelField engine={{ engine: 'gemini', model: '' }} directory={null} onChange={() => {}} />)).toContain('Loading Gemini CLI’s models…');
    expect(renderToStaticMarkup(<BotModelField engine={{ engine: 'claude', model: 'opus[1m]' }} directory={null} onChange={() => {}} />)).toMatch(/<option value="other" selected="">Another model…[\s\S]*aria-label="Bot model ID"[^>]*value="opus\[1m\]"/);
    // A model saved before the check shows in the ID field, where it can be shortened, with what to fix.
    for (const engine of ['codex', 'claude'] as const) {
      const html = renderToStaticMarkup(<BotModelField engine={{ engine, model: '', effort: 'xhigh' }} directory={null} onChange={() => {}} />);
      expect(html).toContain('aria-label="Bot reasoning effort"');
      expect(html).toContain('value="xhigh" selected="">Extra High');
    }
    const odd = renderToStaticMarkup(<BotModelField engine={{ engine: 'claude', model: 'Opus 5.5' }} directory={null} onChange={() => {}} />);
    expect(odd).toContain('value="Opus 5.5"'); expect(odd).toContain('This model can’t be saved.'); expect(odd).toContain('Other changes save');
    // A custom agent Trace does not know as taking models keeps its own.
    expect(renderToStaticMarkup(<BotModelField engine={{ engine: 'custom', agent: 'gone', model: '' }} directory={null} onChange={() => {}} />)).toContain('does not take a model from Trace');
  });

  it('lists apps to choose with an Add button, and those that cannot be one with why', () => {
    const choices = appChoices([{ id: 'a', name: 'Docs', engine: 'claude', enabled: true, transport: { type: 'http', url: 'https://mcp.example.com/mcp', headerSecretNames: [] }, source: { path: '/p', scope: 'user', format: 'json' }, status: 'unknown' },
      { id: 'b', name: 'Files', engine: 'codex', enabled: true, transport: { type: 'stdio', command: 'npx', args: [], envVariableNames: [] }, source: { path: '/p', scope: 'project', format: 'toml' }, status: 'unknown' }], []);
    const html = renderToStaticMarkup(<PickList label="Apps" find="Find an app" loaded={{ state: 'ready', inventory: { servers: [], extensions: [], warnings: [] } }} choices={choices} empty="None" full={null} note="Note" onPick={() => {}} onClose={() => {}} />);
    const rows = html.split('<li').slice(1);
    expect(rows[0]).toContain('aria-label="Add Docs"'); expect(rows[0]).toContain('Claude Code, on this computer');
    expect(rows[1]).toContain('Can’t add'); expect(rows[1]).toContain('runs a program on this computer'); expect(rows[1]).not.toContain('<button');
    expect(renderToStaticMarkup(<PickList label="Apps" find="Find an app" loaded={{ state: 'failed', error: 'Select an accessible absolute project folder.' }} choices={[]} empty="None" full={null} note="Note" onPick={() => {}} onClose={() => {}} />)).toContain('Could not read the list: Select an accessible');
  });
  it('says where the first run is: the note while it waits or was not sent, a task channel open rather than done', () => {
    const run = (change: Partial<BotRun>): BotRun => ({ id: 'r', botId: 'b', routineId: 'o', trigger: 'run by hand', at: '2026-12-09T09:00:00Z', result: 'queued', note: 'Waiting for its turn.', ...change });
    expect(firstRunWords(null).text).toMatch(/waiting to start/);
    expect(firstRunWords(run({ note: 'Waiting: you are writing in the bot’s chat, or it is busy.' }))).toEqual({ tone: 'hint', text: 'Waiting: you are writing in the bot’s chat, or it is busy.' });
    expect(firstRunWords(run({ result: 'held', note: 'Not sent: for 30 minutes you were writing in the bot’s chat, or it was busy.' }))).toMatchObject({ tone: 'warning', text: expect.stringMatching(/^Not sent/) });
    expect(firstRunWords(run({ result: 'done', where: 'task', note: 'Started in a new channel; its task is on the Tasks board.' })).text).toMatch(/^Its task channel is open: it works there/);
    expect(firstRunWords(run({ result: 'done', where: 'fresh', note: 'Done.' }))).toEqual({ tone: 'success', text: 'Its first run is done.' });
    // Only a run that did its work says that is what it will do; a task run's work goes on in its channel.
    expect(firstRunAfter(run({ result: 'done', where: 'fresh' }))).toBe('That’s what it will do on its own from now on. '); expect(firstRunAfter(run({ result: 'done', where: 'task' }))).toBe('');
    expect(firstRunAfter(run({ result: 'failed', where: 'fresh' }))).toMatch(/^Fix what it says above/);
  });
  it('says in the routine editor which read-only commands a template’s routine has, and when an edit removed them', () => {
    const made = fromTemplate('pr-reviewer', templateAnswers('pr-reviewer', { timezone: 'UTC', engine: { engine: 'claude', model: '' }, directory: '/w', repo: 'o/r' })).routines[0];
    const form = { ...NEW_ROUTINE(), id: 'r', name: made.name, instruction: made.instruction, kind: 'github' as const, target: made.target, allowed: true };
    const editor = (instruction: string) => renderToStaticMarkup(<RoutineEditor form={{ ...form, instruction }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(editor(made.instruction)).toContain('On its own it may run gh pr list, gh pr view, gh pr diff, gh pr checks without asking'); expect(editor(made.instruction)).toContain('Edits to this instruction remove the read-only commands it may run.');
    expect(editor(`${made.instruction} Also push.`)).toContain('it no longer has the read-only commands'); expect(editor(made.instruction)).not.toContain('open tasks');
    const standup = fromTemplate('daily-standup', templateAnswers('daily-standup', { timezone: 'UTC', engine: { engine: 'claude', model: '' }, directory: '/w' })).routines[0];
    const told = renderToStaticMarkup(<RoutineEditor form={{ ...form, kind: 'schedule', instruction: standup.instruction }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(told).toContain('Trace also gives it this project’s open tasks. Edits to this instruction remove the read-only commands it may run and the tasks.'); expect(told).toContain('gh release list, read_memory, list_open_items without asking');
    expect(renderToStaticMarkup(<RoutineEditor form={NEW_ROUTINE()} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).not.toContain('read-only commands');
  });
  it('opens New bot on the six templates, with Start from scratch, and goes on only once one is chosen', () => {
    const html = renderToStaticMarkup(<BotWizard bots={[]} pausedAll={false} agents={[]} onData={() => {}} onScratch={() => {}} onClose={() => {}} />);
    expect(html.match(/class="ui-row bot-template/g)).toHaveLength(6); for (const title of ['Reviews pull requests', 'Daily standup', 'Issue triage', 'Explains failing checks', 'Weekly dependency check', 'General helper']) expect(html).toContain(title);
    expect(html).toContain('Start from scratch'); expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Next/);
  });

  it('offers Jobs from other bots: the other bots to tick, then what to do with a job and where it runs', () => {
    const bots = [{ id: 'a', name: 'Ops' }, { id: 'b', name: 'Reviewer' }];
    const off = renderToStaticMarkup(<BotHandoffField id="b" engine="claude" bots={bots} value={null} onChange={() => {}} />);
    expect(off).toContain('Bots that may hand it work'); expect(off).toContain('>Ops</label>'); expect(off).not.toContain('>Reviewer</label>'); expect(off).not.toContain('Handoff instruction');
    const on = renderToStaticMarkup(<BotHandoffField id="b" engine="claude" bots={bots} value={{ acceptsFrom: ['a'], instruction: 'Review it.', target: 'fresh', paused: false }} onChange={() => {}} />);
    expect(on).toContain('Review it.</textarea>'); expect(on).toContain('Take jobs from runs that read outside text'); expect(on.match(/aria-label="Handoff target"[\s\S]*?<\/select>/)![0].match(/<option/g)).toHaveLength(2);
    // A custom agent and a Gemini CLI bot take jobs in their chat only; a bot alone has no one to take from.
    for (const engine of ['custom', 'gemini'] as const) { const html = renderToStaticMarkup(<BotHandoffField engine={engine} bots={bots} value={{ acceptsFrom: ['a'], instruction: '', target: 'fresh', paused: false }} onChange={() => {}} />); expect(html).toMatch(/<select[^>]*aria-label="Handoff target"[^>]*disabled=""/); expect(html).not.toContain('On its own, then reports'); }
    expect(renderToStaticMarkup(<BotHandoffField id="a" engine="claude" bots={[bots[0]]} value={null} onChange={() => {}} />)).toContain('Add another bot first');
  });

  it('lets agents in the project’s channels message a bot only when the person ticks it, and says why it cannot be ticked', () => {
    const field = (change: Partial<Parameters<typeof BotChannelsField>[0]> = {}) => renderToStaticMarkup(<BotChannelsField engine="codex" own={false} value={false} onChange={() => {}} {...change} />);
    expect(field()).toMatch(/<input type="checkbox"\/>Let agents in this project’s channels message it/); expect(field({ value: true })).toContain('checked=""'); expect(field({ engine: 'gemini' })).toContain('checkbox'); expect(field({ own: true })).not.toContain('checkbox');
    // Changing files for them: offered once messages are on, and only to a bot that works in a copy and may edit.
    const edits = { value: true, onEdits: () => {}, copy: true, level: 'edits' as const }; const second = (html: string) => html.match(/<input[^>]*>(?=Let it change files for them)/)?.[0];
    expect(second(field({ ...edits, value: false }))).toBeUndefined(); expect(second(field(edits))).toBe('<input type="checkbox"/>'); expect(second(field({ ...edits, edits: true }))).toContain('checked=""'); for (const engine of ['claude', 'codex'] as const) expect(second(field({ ...edits, engine }))).not.toContain('disabled');
    for (const change of [{ copy: false }, { copy: null }, { level: 'ask' as const }, { engine: 'custom' as const }, { engine: 'gemini' as const }]) expect(second(field({ ...edits, ...change })), JSON.stringify(change)).toContain('disabled=""'); expect(second(field({ ...edits, edits: true, copy: false })), 'it can always be turned off').not.toContain('disabled');
    const view = { ...NEW_BOT(), id: '55555555-5555-4555-8555-555555555555', routines: [], channels: true, channelRoutine: 'c' } as unknown as BotView; const form = botForm(view);
    expect(botSave(form)).not.toHaveProperty('channels'); expect(botSave(form)).not.toHaveProperty('channelEdits'); expect(botSave({ ...form, channelEdits: true })).toMatchObject({ channelEdits: true }); expect(botSave({ ...form, teamDirectory: '/work/app' }).bot).not.toHaveProperty('teamDirectory'); expect(botSave({ ...form, channels: false })).toMatchObject({ channels: false }); expect(botSave({ ...NEW_BOT(), factsText: '' })).not.toHaveProperty('channels'); expect(botSave({ ...NEW_BOT(), factsText: '', channels: true })).toMatchObject({ channels: true });
    // Which folder is a copy only Trace's own look at it tells: said for the one the bot was saved with, never for another chosen since, and not for a new bot.
    const there = { kind: 'project' as const, directory: '/work/app-copy' }; const inCopy = botForm({ ...view, folder: there, teamDirectory: '/work/app' } as BotView); expect(copyOf(inCopy)).toBe(true); expect(copyOf({ ...inCopy, folder: { kind: 'project', directory: '/work/app' } })).toBeNull(); expect(copyOf({ ...inCopy, folder: { ...there } })).toBe(true);
    expect(copyOf(botForm({ ...view, folder: there } as BotView))).toBe(false); expect(copyOf({ ...NEW_BOT(), folder: there })).toBeNull(); expect(field({ ...edits, copy: null })).toContain('Save the bot with this folder first');
    // A copy that is a team of its own: Trace's reason for it, not that the folder is no copy.
    const note = 'Its folder is a copy of App. This team stays its own because it is paused.'; const apart = field({ ...edits, copy: false, note }); expect(apart).toContain(note); expect(apart).not.toContain('Only for a bot whose folder is a copy'); expect(second(apart)).toContain('disabled=""'); expect(field({ ...edits, copy: null, note })).not.toContain(note); expect(field({ ...edits, note })).not.toContain(note);
    expect(botSave(botForm({ ...view, folder: there, copyNote: note } as BotView)).bot).not.toHaveProperty('copyNote'); expect(botSave(inCopy).bot).not.toHaveProperty('folderWas');
    // In the real form: offered as the bot was saved, and the folder, the level and the choice reach it.
    const whole = (form: Parameters<typeof BotEditor>[0]['form']) => renderToStaticMarkup(<BotEditor form={form} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />); const may = { ...inCopy, permissions: 'edits' as const };
    expect(second(whole(may))).toBe('<input type="checkbox"/>'); expect(second(whole({ ...may, channelEdits: true }))).toContain('checked=""'); expect(whole({ ...may, folder: { kind: 'project', directory: '/work/app' } })).toContain('Save the bot with this folder first'); expect(second(whole({ ...may, permissions: 'ask' }))).toContain('disabled=""'); expect(whole({ ...may, teamDirectory: undefined, copyNote: note })).toContain(note);
    expect(runName(view, { routineId: 'c' })).toBe('Messages from channels'); expect(runName(view, { routineId: 'gone' })).toBe('A deleted routine');
  });
  it('sends a bot’s jobs from other bots only when they changed', () => {
    const view = { ...NEW_BOT(), id: '55555555-5555-4555-8555-555555555555', routines: [], handoff: { acceptsFrom: ['a'], instruction: 'Review it.', target: 'chat', paused: false, routineId: 'r' } } as unknown as BotView;
    const form = botForm(view); expect(botSave(form)).not.toHaveProperty('handoff'); expect(botSave(form).bot).not.toHaveProperty('routines');
    expect(botSave({ ...form, handoff: { ...form.handoff!, paused: true } })).toMatchObject({ handoff: { acceptsFrom: ['a'], paused: true } });
    expect(botSave({ ...NEW_BOT(), factsText: '' })).not.toHaveProperty('handoff');
  });

  it('offers a web address with the rule it must keep, its choice once written, and a test and new secret once saved', () => {
    const field = (value: Parameters<typeof BotSendField>[0]['value'], saved = false, fallback?: string) => renderToStaticMarkup(<BotSendField legend="Also send results to" value={value} onChange={() => {}} saved={saved} fallback={fallback} busy={false} onTest={async () => null} onSecret={() => {}} />);
    const empty = field(null, false, 'https://hooks.example.com/all'); expect(empty).toContain('https only. http only to this computer'); expect(empty).not.toContain('What to send'); expect(empty).toContain('its results go to the bot’s address, https://hooks.example.com/all');
    const written = field({ url: 'https://hooks.example.com/x', send: 'always', local: false }); expect(written).toContain('Allow a local network address'); expect(written).not.toContain('Send a test');
    expect([...written.match(/what to send"[\s\S]*?<\/select>/)![0].matchAll(/<option[^>]*>([^<]*)</g)].map((match) => match[1])).toEqual(['Important things', 'Every run']);
    // A saved address shows masked, with Replace address and Remove, and no box holding it.
    const saved = field({ url: '', send: 'always', local: false, shown: 'https://hooks.slack.com/…/•••' }, true);
    expect(saved).toContain('https://hooks.slack.com/…/•••'); expect(saved).toContain('Slack cannot check Trace’s signature'); expect(written).not.toContain('cannot check Trace’s signature');
    expect(field({ url: 'https://discord.com/api/webhooks/1/abc', send: 'always', local: false })).toContain('Discord gets each result as a message'); expect(saved).toMatch(/Replace address[\s\S]*Remove/); expect(saved).not.toContain('type="url"'); expect(saved).toMatch(/Send a test[\s\S]*New secret/);
  });

  it('sends a web address only when it changed, and an emptied one as none', () => {
    const bot = '55555555-5555-4555-8555-555555555555'; const hook = { url: '', send: 'important' as const, local: false, shown: 'https://hooks.example.com/…/•••' };
    const opened = { ...NEW_ROUTINE(), id: '44444444-4444-4444-8444-444444444444', webhook: hook, webhookWas: JSON.stringify(hook) };
    expect(routineSave(bot, opened, 'claude')).not.toHaveProperty('webhook'); expect(routineSave(bot, { ...opened, webhook: null }, 'claude')).toMatchObject({ webhook: null });
    // A choice changed keeps the saved address (none sent); a replaced one sends the new address.
    expect(routineSave(bot, { ...opened, webhook: { ...hook, send: 'always' } }, 'claude').webhook).toEqual({ send: 'always', local: false });
    expect(routineSave(bot, { ...opened, webhook: { ...hook, url: ' https://new.example.com/x ' } }, 'claude').webhook).toEqual({ url: 'https://new.example.com/x', send: 'important', local: false });
    expect(routineSave(bot, { ...NEW_ROUTINE(), webhook: { url: '  ', send: 'important', local: false } }, 'claude')).not.toHaveProperty('webhook');
    const view = { ...NEW_BOT(), id: bot, routines: [], webhook: { shown: hook.shown, send: 'important', local: false } } as unknown as BotView; expect(botSave(botForm(view))).not.toHaveProperty('webhook');
    expect(botSave({ ...botForm(view), webhook: { ...hook, local: true } })).toMatchObject({ webhook: { local: true } });
  });
});

describe('a paused bot’s note while a run of the background runner is still going (audit finding 8)', () => {
  it('says stopping or finishing, for the bot’s own pause and its team’s alike, and stopped only once it is', () => {
    expect(pausedNote({ paused: true }, false)).toBe(PAUSED_NOTE); expect(pausedNote({ paused: false, teamPaused: true }, false)).toBe(TEAM_PAUSED_NOTE);
    expect(pausedNote({ paused: true, stopping: true }, false)).toMatch(/still being stopped/); expect(pausedNote({ paused: false, teamPaused: true, stopping: true }, false)).toMatch(/^Paused with its team: .*still being stopped/);
    expect(pausedNote({ paused: true, finishing: true }, false)).toMatch(/finishes first/); expect(pausedNote({ paused: false, teamPaused: true, finishing: true }, false)).toMatch(/^Paused with its team: .*finishes first/);
    for (const note of [pausedNote({ paused: true, stopping: true }, false), pausedNote({ paused: true, finishing: true }, false)]) expect(note).not.toMatch(/was stopped/);
  });
});

describe('Discord in a bot’s settings (section 18)', () => {
  const bot = '11111111-1111-4111-8111-111111111111';
  it('sends Post to Discord only when it changed, as the choices that are on', () => {
    const off = botForm({ ...NEW_BOT(), id: bot, routines: [] } as unknown as BotView); expect(botSave(off)).not.toHaveProperty('discord');
    expect(botSave({ ...off, discord: {} })).toMatchObject({ discord: {} }); expect(botSave({ ...off, discord: { full: true, handoffs: false } })).toMatchObject({ discord: { full: true } });
    const on = botForm({ ...NEW_BOT(), id: bot, routines: [], discord: { on: true, full: true, handoffs: false, channel: 'ops', note: null } } as unknown as BotView);
    expect(on.discord).toEqual({ full: true }); expect(botSave(on)).not.toHaveProperty('discord'); expect(botSave({ ...on, discord: null })).toMatchObject({ discord: null });
    // Turned off by Trace (its channel was deleted): off, with the note shown.
    expect(botForm({ ...NEW_BOT(), id: bot, routines: [], discord: { on: false, full: false, handoffs: false, channel: null, note: 'Its channel #ops was deleted.' } } as unknown as BotView).discord).toBeNull();
  });

  it('offers Connect Discord until it is connected, then the choices, the channel and Send a test', () => {
    const editor = (discord: Parameters<typeof BotEditor>[0]['discord'], form = { ...NEW_BOT(), id: bot, name: 'Ops' }) => renderToStaticMarkup(<BotEditor form={form} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} discord={discord} />);
    const off = editor({ state: 'off', test: async () => null }); expect(off).toContain('Connect Discord'); expect(off).toContain('Post to Discord'); expect(off).not.toContain('whole answer');
    const on = editor({ state: 'connected', channel: 'ops', note: null, test: async () => null }, { ...NEW_BOT(), id: bot, name: 'Ops', discord: { full: true }, discordWas: JSON.stringify({ full: true }) } as never);
    expect(on).not.toContain('Connect Discord'); expect(on).toContain('It posts in #ops.'); expect(on).toContain('sent to Discord and stored by Discord'); expect(on).toContain('Send a test'); expect(on).toMatch(/checked=""[^>]*\/>Also post each finished run’s whole answer/);
    const noted = editor({ state: 'connected', channel: null, note: 'Its channel #ops was deleted in Discord, so Post to Discord was turned off.', test: async () => null }); expect(noted).toContain('was deleted in Discord');
    // The New bot wizard's editor has no Discord field.
    expect(renderToStaticMarkup(<BotEditor form={NEW_BOT()} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />)).not.toContain('Post to Discord');
  });

  it('talking from Discord: on with posting, its level (Allow edits only when the chat may edit), its wait, kept only when they differ', () => {
    const editor = (form: object) => renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), id: bot, name: 'Ops', ...form } as never} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} discord={{ state: 'connected', channel: 'ops', note: null, test: async () => null }} />);
    const asks = editor({ discord: {} }); expect(asks).toMatch(/checked=""[^>]*\/>Talk to this bot from Discord/); expect(asks).toContain('aria-label="Discord level"'); expect(asks).toMatch(/<option value="edits" disabled="">/); expect(asks).toContain('value="15"');
    const edits = editor({ permissions: 'full', discord: { level: 'edits', minutes: 30 } }); expect(edits).toMatch(/<option value="edits" selected="">/); expect(edits).toContain('value="30"'); expect(edits).not.toContain('Full access from Discord<');
    // A Codex bot the same, in its own words: nothing of Claude's, and at Allow edits it says that it still asks before edits.
    const codex = editor({ engine: { engine: 'codex', model: '' }, permissions: 'edits', discord: {} }); expect(codex).toContain('aria-label="Discord level"'); expect(codex).toContain('Your own Codex rules still apply'); expect(codex).not.toMatch(/Claude’s default mode|safe commands|asks before both/);
    expect(editor({ engine: { engine: 'codex', model: '' }, permissions: 'edits', discord: { level: 'edits' } })).toContain('Codex cannot edit files unasked and still ask before every command, so from Discord it asks before both');
    const custom = editor({ engine: { engine: 'custom', agent: 'hermes', model: '' }, discord: {} }); expect(custom).toContain('Trace cannot be sure that it asks before running commands'); expect(custom).not.toContain('aria-label="Discord level"');
    // A Gemini CLI bot at Ask only, with the reason, also where Allow edits was saved for it before.
    const gemini = editor({ engine: { engine: 'gemini', model: '' }, permissions: 'full', discord: { level: 'edits' } }); expect(gemini).toMatch(/<option value="ask" selected="">/); expect(gemini).toMatch(/<option value="edits" disabled="">/); expect(gemini).toContain('above Ask, Gemini CLI follows its own permission settings, which Trace cannot set for a chat');
    const words = gemini.slice(gemini.indexOf('Talk to this bot from Discord')); expect(words).toContain('Your own Gemini CLI permission rules still apply'); expect(words).not.toMatch(/Claude|Codex|safe commands|while its chat may only ask/);
    expect(editor({ discord: { talk: false } })).not.toContain('aria-label="Discord level"');
    expect(asks).toMatch(/checked=""[^>]*\/>Show its reply while it writes/); expect(editor({ discord: { live: false } })).toMatch(/<input type="checkbox"\/>Show its reply while it writes/); expect(editor({ discord: { talk: false } })).not.toContain('while it writes');
    expect(botSave({ ...botForm({ ...NEW_BOT(), id: bot, routines: [], discord: { on: true, full: false, handoffs: false, channel: 'ops', note: null, talk: true, level: 'ask', minutes: 15, live: true } } as unknown as BotView), discord: { live: false } })).toMatchObject({ discord: { live: false } });
    const view = botForm({ ...NEW_BOT(), id: bot, routines: [], discord: { on: true, full: false, handoffs: false, channel: 'ops', note: null, talk: true, level: 'ask', minutes: 15 } } as unknown as BotView);
    expect(view.discord).toEqual({}); expect(botSave(view)).not.toHaveProperty('discord');
    expect(botSave({ ...view, discord: { talk: false, level: 'edits', minutes: 20 } })).toMatchObject({ discord: { talk: false, level: 'edits', minutes: 20 } });
  });
});

describe('the Bots page, after the December 2026 critique', () => {
  const botId = '66666666-6666-4666-8666-666666666666'; const routineId = '77777777-7777-4777-8777-777777777777';
  const view = (change: Partial<BotView> = {}) => ({ ...NEW_BOT(), id: botId, name: 'Ops', chatSessionId: botId, paused: false, createdAt: '2026-12-01T00:00:00Z', memoryKey: 'bot-66666666', directory: '/b', nextAt: null, state: 'idle', lastRun: null, routineNext: {},
    routines: [{ id: routineId, name: 'Morning check', instruction: 'Check.', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'UTC' }, target: 'chat', paused: false, checkedAt: '2026-12-01T00:00:00Z' }, { id: '88888888-8888-4888-8888-888888888888', name: 'Triage', instruction: 'Triage.', trigger: { kind: 'webhook' }, target: 'chat', paused: false, checkedAt: '2026-12-01T00:00:00Z' }], ...change }) as unknown as BotView;
  const run = (change: Partial<BotRun>): BotRun => ({ id: 'r1', botId, routineId, trigger: 'Schedule', at: '2026-12-09T09:00:00Z', result: 'done', note: 'Answered in its chat.', ...change });

  // What a bot is doing is the roster's words and dot now (shared/bot-teams.test.ts); a run's result keeps its badge.
  it('draws a run’s result green only when it did its work', () => {
    expect(RESULT_TONE.done).toBe('success'); expect(RESULT_TONE.failed).toBe('danger'); expect(RESULT_TONE.skipped).toBe('neutral');
  });

  it('shows each run’s result as a badge, and Run again and Open chat on a failed one, with a filter by routine', () => {
    const html = renderToStaticMarkup(<RunsList bot={view()} runs={[run({}), run({ id: 'r2', result: 'failed', note: 'Did not start: All 8 channels are in use.' })]} busy={false} pausedAll={false} onClose={() => {}} onRunAgain={() => {}} onOpenChat={() => {}} />);
    expect(html).toContain('Runs · Ops'); expect(html).toContain('<span class="ui-badge success">Done</span>'); expect(html).toContain('<span class="ui-badge danger">Failed</span>');
    const rows = html.split('<li').slice(1); expect(rows[0]).not.toContain('Run again'); expect(rows[1]).toContain('Run again'); expect(rows[1]).toContain('Open chat');
    expect(html).toContain('aria-label="Runs of routine"');
    expect(renderToStaticMarkup(<RunsList bot={view()} runs={[run({ result: 'failed' })]} busy={false} pausedAll onClose={() => {}} onRunAgain={() => {}} onOpenChat={() => {}} />)).toMatch(/<button[^>]*disabled=""[^>]*title="Every bot is paused: resume them to run"/);
  });

  it('names the routine’s bot in its title, offers Save and run now, and says why it cannot be saved', () => {
    const form = { ...NEW_ROUTINE(), id: routineId, name: 'Morning check', instruction: 'Check.', timezone: 'UTC' };
    const html = renderToStaticMarkup(<RoutineEditor form={form} engine="claude" bot={{ name: 'Ops', avatar: { kind: 'initial', color: '#4f8cff' } }} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(html).toContain('>Morning check · Ops</h2>'); expect(html).toContain('Save and run now'); expect(html).toContain('Your time zone:');
    // A paused routine runs on Save and run now too (Run now is a person's choice, service.ts); only Pause all stops it, and then says so beside it.
    expect(renderToStaticMarkup(<RoutineEditor form={{ ...form, paused: true }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />)).toMatch(/<button type="button" class="button secondary"><svg[^]*?Save and run now/);
    const held = renderToStaticMarkup(<RoutineEditor form={form} engine="claude" canRun={false} setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(held).toMatch(/<button type="button" class="button secondary" disabled=""[^>]*>.*Save and run now/); expect(held).toContain(`role="status">${PAUSED_ALL_RUN}</small>`);
    expect(routineProblem({ ...form, kind: 'github', repos: '' })).toBe('Name at least one repository.'); expect(routineProblem({ ...form, name: '' })).toBe('Give the routine a name.'); expect(routineProblem(form)).toBe('');
    const github = renderToStaticMarkup(<RoutineEditor form={{ ...form, kind: 'github', repos: '' }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(github).toContain('placeholder="owner/repo"'); expect(github).toContain('Name at least one repository.'); expect(github).not.toContain('KGeary1995');
  });

  it('sets a bot’s settings out in parts, with More folded until something in it is set, and names each colour', () => {
    const fresh = renderToStaticMarkup(<BotEditor form={NEW_BOT()} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} discord={{ state: 'off', test: async () => null }} />);
    for (const part of ['Who it is', 'Agent and folder', 'What it may do', 'Instructions', 'Skills and apps']) expect(fresh).toContain(`<h3>${part}</h3>`);
    expect(fresh.match(/<details class="bot-section bot-more">/g)).toHaveLength(5); expect(fresh).not.toContain('bot-more" open');
    expect(fresh).toContain('aria-label="Colour Blue"'); expect(fresh).not.toContain('aria-label="Colour #');
    expect(fresh).toContain('Give the bot a name.'); expect(fresh).not.toContain('Saving a change stops its chat, and any reply in progress; it then starts');
    // Codex at Ask reads beyond the bot's folder, which only a Codex bot's settings say.
    expect(fresh).not.toContain('it can read files outside the bot’s folder'); const codex = { ...NEW_BOT(), engine: { engine: 'codex' as const, model: '' } };
    const settings = (form: typeof codex) => renderToStaticMarkup(<BotEditor form={form} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} discord={{ state: 'off', test: async () => null }} />);
    expect(settings({ ...codex, permissions: 'ask', routineLevel: 'ask' })).toContain('it can read files outside the bot’s folder'); expect(settings({ ...codex, permissions: 'edits', routineLevel: 'edits' })).not.toContain('it can read files outside the bot’s folder');
    // The signing details are for developers, behind their own fold.
    expect(fresh).toMatch(/<summary>For developers<\/summary>[\s\S]*X-Trace-Signature/);
    const saved = renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), id: botId, name: 'Ops', webhook: { url: 'https://x.example.com/h', send: 'important', local: false } }} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} remove={{ asking: false, ask: () => {}, keep: () => {}, confirm: () => {} }} />);
    expect(saved).toContain('<details class="bot-section bot-more" open=""><summary><h3>Send results to a web address</h3><small>On</small>'); expect(saved).toContain('Settings · Ops'); expect(saved).toContain('aria-label="Delete bot Ops"'); expect(saved).toContain('>Delete bot</button>');
    expect(saved).toContain('then starts a new conversation on that login'); expect(botProblem({ name: 'Ops', folder: { kind: 'project', directory: ' ' } })).toBe('Choose its project folder.');
    const asking = renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), id: botId, name: 'Ops' }} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} remove={{ asking: true, ask: () => {}, keep: () => {}, confirm: () => {} }} />);
    expect(asking).toContain('Delete this bot and its routines? Its chat channel and memory notes stay.');
  });

  it('starts a template’s bot at Ask, lets the wizard choose, and says what its routine reads in plain words', () => {
    const answers = templateAnswers('daily-standup', { timezone: 'UTC', engine: { engine: 'claude', model: '' }, directory: '/w' }); expect(answers.permissions).toBe('ask');
    const review = renderToStaticMarkup(<WizardReview id="daily-standup" answers={answers} agents={[]} />);
    expect(review).toContain('Ask: it asks before it changes files'); expect(review).toContain('read pull requests, check runs and releases on GitHub and read this project’s shared memory without asking');
    expect(review).toMatch(/<summary>For developers<\/summary>[\s\S]*gh pr list/);
    expect(renderToStaticMarkup(<WizardReview id="daily-standup" answers={{ ...answers, permissions: 'edits' }} agents={[]} />)).toContain('Allow edits: it changes files in its folder without asking');
    // A Gemini CLI bot's routine runs in its chat, which it has as the others do.
    const gemini = renderToStaticMarkup(<WizardReview id="daily-standup" answers={{ ...answers, engine: { engine: 'gemini', model: '' } }} agents={[]} />); expect(gemini).toContain('Gemini CLI · its default model'); expect(gemini).toContain('Its routine runs in its chat'); expect(gemini).toContain(GEMINI_NOTE); expect(review).not.toContain(GEMINI_NOTE);
    expect(renderToStaticMarkup(<BotAgentField engine={{ engine: 'gemini', model: '' }} agents={[]} onChange={() => {}} />)).toContain('<option value="gemini" selected="">Gemini CLI chat</option>');
    // Each template's letter is its title's.
    const wizard = renderToStaticMarkup(<BotWizard bots={[]} pausedAll={false} agents={[]} onData={() => {}} onScratch={() => {}} onClose={() => {}} />);
    expect([...wizard.matchAll(/class="bot-avatar bot-tone-\d" aria-hidden="true">(.)</g)].map((match) => match[1])).toEqual(['R', 'D', 'I', 'E', 'W', 'G']);
  });
});

describe('a bot sheet', () => {
  it('stays open on Escape while it is busy (saving, or the New bot wizard creating), and closes otherwise', () => {
    const onClose = vi.fn(); const event = { preventDefault: vi.fn() };
    cancelSheet(event, true, onClose); expect(onClose).not.toHaveBeenCalled(); expect(event.preventDefault).toHaveBeenCalled();
    cancelSheet(event, false, onClose); expect(onClose).toHaveBeenCalledOnce();
  });
  it('tells the page when its dialog closed by itself, but not when the sheet’s own going closed it', () => {
    const onClose = vi.fn(); closedSheet(true, onClose); expect(onClose).not.toHaveBeenCalled(); closedSheet(false, onClose); expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('what the Bots page says after an action', () => {
  it('scrolls to it with one ref callback, the same function on every draw, so a later draw does not scroll the page back', () => {
    const node = { scrollIntoView: vi.fn() } as unknown as HTMLElement; reveal(node); reveal(null);
    expect(node.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });
  it('keeps the save’s warning when Save and run now’s run fails too', () => {
    expect(besideWarning('Saved, but GitHub is not signed in.', 'The bot is paused.')).toBe('Saved, but GitHub is not signed in. The bot is paused.');
    expect(besideWarning('', 'The bot is paused.')).toBe('The bot is paused.');
  });
  it('keeps a New bot wizard’s warning that came after the wizard was gone, for the page', () => {
    useLostBotWarning.setState({ text: 'Its routine was not added.' }); expect(useLostBotWarning.getState().text).toBe('Its routine was not added.'); useLostBotWarning.setState({ text: null });
  });
});

describe('the Bots page, after the 1.72 audit', () => {
  // The roster of cards these tests drew is the team roster now: its names and its Paused note are in bots/BotTeams.test.tsx.
  it('opens New bot with N, but never while typing, in a terminal or menu, with a modifier, or over an open sheet', () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...mods });
    const on = (selector: string | null) => ({ closest: (wanted: string) => selector && wanted.split(', ').includes(selector) ? {} : null });
    expect(newBotKey(key('n'), on(null), false)).toBe(true); expect(newBotKey(key('N'), null, false)).toBe(true);
    for (const field of ['input', 'textarea', 'select', '.xterm', '[role="menu"]', 'dialog']) expect(newBotKey(key('n'), on(field), false)).toBe(false);
    expect(newBotKey(key('n'), on(null), true)).toBe(false); expect(newBotKey(key('m'), on(null), false)).toBe(false);
    for (const mod of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'defaultPrevented'] as const) expect(newBotKey(key('n', { [mod]: true }), on(null), false)).toBe(false);
  });
  it('waits while any overlay is open, not only a dialog element: the Needs you list, a listbox, a menu (B4)', () => {
    expect(BOT_KEY_OVERLAYS.split(', ')).toEqual(['dialog[open]', '[role="dialog"]', '[role="listbox"]', '[role="menu"]', '.needs-you-list']);
    expect(newBotKey({ key: 'n', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false }, null, true)).toBe(false);
  });

  it('names its sheet by its heading, and reaches Picture… with Tab', () => {
    const html = renderToStaticMarkup(<BotSheet onClose={() => {}}><SheetHead title="Settings · Ops" /></BotSheet>);
    const id = html.match(/<dialog[^>]*aria-labelledby="([^"]+)"/)![1]; expect(html).toContain(`<h2 id="${id}" tabindex="-1" autofocus="">Settings · Ops</h2>`);
    // A real button opens the file box; the input itself stays out of the Tab order.
    const editor = renderToStaticMarkup(<BotEditor form={NEW_BOT()} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(editor).toContain('<button type="button" class="button secondary small">Picture…</button>'); expect(editor).toMatch(/<input type="file"[^>]*hidden=""[^>]*tabindex="-1"/); expect(editor).not.toContain('<label class="button secondary small">Picture');
  });

  it('keeps cron behind For developers, and says webhooks and accounts in plain words first', () => {
    const editor = (form: Partial<ReturnType<typeof NEW_ROUTINE>>) => renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), timezone: 'UTC', ...form }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    const plain = editor({}); expect(plain).not.toContain('Custom (cron)'); expect(plain).toMatch(/<summary>For developers<\/summary><div><button type="button" class="quiet-button small">Write a cron expression instead/);
    // A routine already written as cron shows its expression, with the choice that names it.
    const cron = editor({ pick: null, cron: '*/7 * * * *' }); expect(cron).toContain('<option value="cron" selected="">Custom (cron)</option>'); expect(cron).not.toContain('Write a cron expression instead');
    expect(plain).toContain(`<option value="webhook">${WEBHOOK_WORDS}</option>`); expect(plain).not.toContain('signed webhook');
  });

  it('folds a saved bot’s skills and apps with how many, and writes token counts as people read them', () => {
    expect(listWords(0, 0)).toBe('None'); expect(listWords(1, 0)).toBe('1 skill'); expect(listWords(2, 1)).toBe('2 skills, 1 app'); expect(listWords(0, 3)).toBe('3 apps');
    const saved = renderToStaticMarkup(<BotEditor form={{ ...NEW_BOT(), id: '22222222-2222-4222-8222-222222222222', name: 'Ops' }} setForm={() => {}} agents={[]} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(saved).toContain('<details class="bot-section bot-more"><summary><h3>Skills and apps</h3><small>None</small>');
    expect(tokenWords(21400)).toBe('21,400 tokens'); expect(tokenWords(5)).toBe('5 tokens');
  });
});

describe('the Bots page, after the 1.75 audit', () => {
  const bot = '55555555-5555-4555-8555-555555555555';
  it('takes the saved skills into an open settings form only when a learned skill was saved or undone', () => {
    // Every choice under What it learned did, so Approve, Dismiss or the switch threw away skills being written in the form.
    for (const action of ['bot-learning-switch', 'bot-learning-approve', 'bot-learning-dismiss', 'bot-skill-dismiss']) expect(learnedSkillChange(action), action).toBe(false);
    expect(learnedSkillChange('bot-learning-undo', 'lesson')).toBe(false);
    expect(learnedSkillChange('bot-skill-save')).toBe(true); expect(learnedSkillChange('bot-learning-undo', 'skill')).toBe(true);
  });
  it('keeps a number as typed until the field is left, and saves a schedule that exists whatever is in it', () => {
    // An emptied Day snapped to 1 at once, so typing 20 after it made 120, kept as the 31st.
    expect(within(1, 31, 0)).toBe(1); expect(within(1, 31, 20)).toBe(20); expect(within(1, 31, 120)).toBe(31); expect(within(0, 59, 0)).toBe(0); expect(within(1, 31, NaN)).toBe(1);
    const monthly = (day: number) => ({ ...NEW_ROUTINE(), name: 'Report', instruction: 'Report.', pick: { kind: 'monthly' as const, day, time: '08:00' } });
    const cron = (form: Parameters<typeof routineSave>[1]) => (routineSave(bot, form, 'claude').routine.trigger as { cron: string }).cron;
    expect(cron(monthly(20))).toBe('0 8 20 * *'); expect(cron(monthly(0))).toBe('0 8 1 * *'); expect(cron(monthly(120))).toBe('0 8 31 * *'); expect(routineProblem(monthly(0))).toBe('');
    expect(cron({ ...monthly(1), pick: { kind: 'hourly', minute: 75 } })).toBe('59 * * * *');
    // The field shows what was typed (0 on the way to 20), and the line under it the schedule that would be saved.
    const html = renderToStaticMarkup(<RoutineEditor form={{ ...monthly(0), timezone: 'UTC' }} engine="claude" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(html).toMatch(/aria-label="Routine day"[^>]*value="0"/); expect(html).not.toContain('Use a five-field cron');
  });
  it('keeps a Discord approval wait within 5 to 60 minutes when it is saved, not on each key', () => {
    // An emptied field snapped to 5 at once, so typing 20 after it made 520, saved as 60.
    expect(approvalWait(0)).toBe(5); expect(approvalWait(20)).toBe(20); expect(approvalWait(520)).toBe(60); expect(approvalWait(undefined)).toBe(15);
    const form = botForm({ ...NEW_BOT(), id: bot, routines: [] } as unknown as BotView);
    expect(botSave({ ...form, discord: { minutes: 0 } })).toMatchObject({ discord: { minutes: 5 } }); expect(botSave({ ...form, discord: { minutes: 20 } })).toMatchObject({ discord: { minutes: 20 } });
    expect(botSave({ ...form, discord: { minutes: 520 } })).toMatchObject({ discord: { minutes: 60 } });
  });
});
