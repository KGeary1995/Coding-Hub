import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BotAvatar, BotEditor, botForm, botSave, BotLearningNote, LearnedList, NEW_BOT, NEW_ROUTINE, RoutineEditor, routineSave, SkillOfferEditor, triggerWords } from './BotsPanel';
import type { BotLearningView } from '../../shared/bot-learning';
import { BotModelField, PickList } from './BotPickers';
import { appChoices } from '../../shared/bot-pickers';
import { BotWizard, firstRunAfter, firstRunWords } from './BotWizard';
import { fromTemplate, templateAnswers } from '../../shared/bot-templates';
import type { BotRun, BotView } from '../../shared/bots';
import { BotHandoffField, BotSendField } from './BotLinks';

describe('the Bots page', () => {
  it('says each trigger in words', () => {
    expect(triggerWords({ trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' } })).toBe('Weekdays at 08:00 (Europe/London)');
    expect(triggerWords({ trigger: { kind: 'github', repos: ['o/r'], events: ['checks-failed'] } })).toBe('GitHub o/r: checks fail on a pull request');
    expect(triggerWords({ trigger: { kind: 'webhook' } })).toBe('Signed webhook');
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
    // Gemini CLI has no chat in Trace: its routines can only be tasks, so there is nothing to choose.
    const gemini = renderToStaticMarkup(<RoutineEditor form={{ ...NEW_ROUTINE(), target: 'task' }} engine="gemini" setForm={() => {}} busy={false} onSave={() => {}} onCancel={() => {}} />);
    expect(gemini).toMatch(/<select[^>]*aria-label="Routine target"[^>]*disabled=""/); expect(gemini).toContain('on the Tasks board');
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
    expect(routineSave(bot, { ...NEW_ROUTINE(), target: 'fresh' }, 'gemini').routine.target).toBe('task');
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
    expect(off).toMatch(/aria-label="Bot Claude account"[^>]*><option value="" selected="">Default · existing CLI login/); expect(editor({ ...NEW_BOT(), engine: { engine: 'codex', model: '' } })).not.toContain('Bot Claude account');
  });

  it('groups a picker’s choices as Settings → Tools does, the bot’s agent’s groups first', () => {
    const choices = [{ key: 'a', name: 'From Claude', detail: '', where: '', origin: 'claude-computer' as const, value: 1 }, { key: 'b', name: 'From Codex', detail: '', where: '', origin: 'codex-computer' as const, value: 2 }];
    const html = renderToStaticMarkup(<PickList label="Skills" find="Find" loaded={{ state: 'ready', inventory: { servers: [], extensions: [], warnings: [] } }} choices={choices} empty="" full={null} note="" engine="codex" onPick={() => {}} onClose={() => {}} />);
    expect(html.indexOf('Codex: this computer')).toBeGreaterThan(-1); expect(html.indexOf('Codex: this computer')).toBeLessThan(html.indexOf('This computer (Claude Code)'));
    expect(html).toContain('<details'); expect(html).toContain('<span class="tr-visually-hidden">1 item</span>');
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
    expect(rows[0]).toContain('Lesson · Morning check'); expect(rows[0]).toContain('In effect'); expect(rows[0]).toContain('from the run of'); expect(rows[0]).toContain('>Undo<'); expect(rows[0]).not.toContain('Approve');
    // Learned text is shown as text, never as markup.
    expect(rows[1]).toContain('Waiting for you'); expect(rows[1]).toContain('&lt;b&gt;Use the branch name.&lt;/b&gt;'); expect(rows[1]).toContain('>Approve<'); expect(rows[1]).toContain('>Dismiss<'); expect(rows[1]).not.toContain('>Undo<');
    expect(rows[2]).toContain('Skill · Morning check'); expect(rows[2]).toContain('>Review skill<'); expect(rows[2]).toContain('>Dismiss<');
    expect(rows[3]).toContain('Undone'); expect(rows[3]).toContain('Morning check: Check the board.'); expect(rows[3]).not.toContain('<button');
    expect(renderToStaticMarkup(<LearnedList name="Ops" view={{ on: false, items: [] }} busy={false} onSwitch={() => {}} onApprove={() => {}} onDismiss={() => {}} onUndo={() => {}} onReview={() => {}} />)).toMatch(/<input type="checkbox"\/>Learn from runs[\s\S]*Nothing learned yet\./);
  });

  it('shows an offered skill’s full text to edit before saving, and offers it on the bot’s card', () => {
    const skill = { name: 'Morning check', description: 'How Ops does “Morning check”.', instructions: 'Check the board.\n\nWhat earlier runs taught:\n- Wait for CI.' };
    const html = renderToStaticMarkup(<SkillOfferEditor name="Ops" routine="Morning check" skill={skill} setSkill={() => {}} busy={false} onSave={() => {}} onDismiss={() => {}} onCancel={() => {}} />);
    expect(html).toContain('Save how Ops does “Morning check” as a skill?'); expect(html).toContain('What earlier runs taught:\n- Wait for CI.</textarea>'); expect(html).toContain('>Save skill<');
    const card = renderToStaticMarkup(<BotLearningNote view={{ name: 'Ops', learning: { on: true, pending: 2, offers: [{ routineId: 'r', routine: 'Morning check', skill }] } }} onOpen={() => {}} onReview={() => {}} />);
    expect(card).toContain('2 lessons wait for you to approve.'); expect(card).toContain('Save how Ops does “Morning check” as a skill?');
    expect(renderToStaticMarkup(<BotLearningNote view={{ name: 'Ops', learning: { on: true, pending: 0, offers: [] } }} onOpen={() => {}} onReview={() => {}} />)).toBe('');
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
    expect(editor(`${made.instruction} Also push.`)).toContain('it no longer has the read-only commands');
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
    // A custom agent takes jobs in its chat; a Gemini CLI bot none; a bot alone has no one to take from.
    expect(renderToStaticMarkup(<BotHandoffField engine="custom" bots={bots} value={{ acceptsFrom: ['a'], instruction: '', target: 'fresh', paused: false }} onChange={() => {}} />)).toMatch(/<select[^>]*aria-label="Handoff target"[^>]*disabled=""/);
    expect(renderToStaticMarkup(<BotHandoffField engine="gemini" bots={bots} value={null} onChange={() => {}} />)).toContain('cannot hand it work');
    expect(renderToStaticMarkup(<BotHandoffField id="a" engine="claude" bots={[bots[0]]} value={null} onChange={() => {}} />)).toContain('Add another bot first');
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
    const codex = editor({ engine: { engine: 'codex', model: '' }, discord: {} }); expect(codex).toContain('Only Claude Code bots take messages from Discord'); expect(codex).not.toContain('aria-label="Discord level"');
    expect(editor({ discord: { talk: false } })).not.toContain('aria-label="Discord level"');
    const view = botForm({ ...NEW_BOT(), id: bot, routines: [], discord: { on: true, full: false, handoffs: false, channel: 'ops', note: null, talk: true, level: 'ask', minutes: 15 } } as unknown as BotView);
    expect(view.discord).toEqual({}); expect(botSave(view)).not.toHaveProperty('discord');
    expect(botSave({ ...view, discord: { talk: false, level: 'edits', minutes: 20 } })).toMatchObject({ discord: { talk: false, level: 'edits', minutes: 20 } });
  });
});
