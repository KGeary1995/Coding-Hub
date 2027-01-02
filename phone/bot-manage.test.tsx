import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BotModelPicker, AddBotForm, BotSettingsScreen, BotTools, Confirm, FULL_NOTE, OfferedSkills, QuietHoursForm, RoutineEditor, RunList, SkillEditor, SkillList, TeamTools, raisesToFull, routineFormOf, routineManage, settingsChange, settingsFormOf, skillManage } from './bot-manage';
import { BotsList } from './screens';
import type { RemoteBotRun, RemoteBotSettings, RemoteBots, RemoteRoutineSettings } from '../shared/remote';

/** What the phone draws and asks when it changes bots (docs/bots.md, section 24.9); the computer judges every request again, which its route tests cover. */
const bot: RemoteBotSettings = { id: 'bot-1', name: 'Vera', title: 'Reviewer', engine: 'claude', agent: 'Claude Code', model: '', permissions: 'edits', routineLevel: 'ask', runsPerDay: 24, minutesPerRun: 30, instructions: 'Review changes.', facts: ['Uses pnpm'], skills: [{ name: 'Triage', description: 'Sorts issues', instructions: 'Label each issue <b>first</b>.' }], routines: [], learning: false, teamKey: 'tabc' };
const morning: RemoteRoutineSettings = { id: 'r-1', name: 'Morning check', instruction: 'Look.', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' }, target: 'fresh', paused: false, notify: 'important' };

describe('a bot’s settings form', () => {
  it('offers discovered names and keeps custom IDs when offline or unlisted', () => {
    const models = [{ id: 'claude-opus-5-6', name: 'Opus 5.6' }];
    const picker = (value: string, list = models) => renderToStaticMarkup(<BotModelPicker models={list} value={value} change={() => {}} />);
    expect(picker(models[0].id)).toContain('value="claude-opus-5-6" selected="">Opus 5.6');
    expect(picker('custom')).toContain('value="custom"');
    expect(picker('custom', [])).not.toContain('<select');
  });
  it('asks for only what changed, and nothing when nothing did', () => {
    const form = settingsFormOf(bot); expect(settingsChange(bot, form, false)).toBeNull();
    expect(settingsChange(bot, { ...form, name: ' Verity ', facts: 'Uses npm\n\n  Ships Fridays ' }, false)).toEqual({ action: 'bot-update', botId: 'bot-1', name: 'Verity', facts: ['Uses npm', 'Ships Fridays'] });
    expect(settingsChange(bot, { ...form, engine: 'codex', runsPerDay: '5', minutesPerRun: '10', instructions: 'New.' }, false)).toEqual({ action: 'bot-update', botId: 'bot-1', engine: 'codex', model: '', runsPerDay: 5, minutesPerRun: 10, instructions: 'New.' });
    expect(settingsChange(bot, { ...form, effort: 'max' }, false)).toEqual({ action: 'bot-update', botId: bot.id, effort: 'max' });
    expect(settingsChange({ ...bot, effort: 'max' }, form, false)).toEqual({ action: 'bot-update', botId: bot.id, effort: null });
    // A custom agent keeps its own: only its model is sent.
    const custom = { ...bot, engine: 'custom' as const, agent: 'Aider', model: 'a' }; expect(settingsChange(custom, { ...settingsFormOf(custom), model: 'b' }, false)).toEqual({ action: 'bot-update', botId: 'bot-1', model: 'b' });
  });
  it('says what to fix before asking, and never sends a skill, a folder or a picture with a settings change (the request has no place for them)', () => {
    const form = settingsFormOf(bot);
    expect(settingsChange(bot, { ...form, name: '  ' }, false)).toEqual({ problem: 'Give the bot a name.' }); expect(settingsChange(bot, { ...form, runsPerDay: '0' }, false)).toEqual({ problem: 'Runs a day: a whole number from 1 to 200.' });
    expect(settingsChange(bot, { ...form, minutesPerRun: 'x' }, false)).toEqual({ problem: 'Minutes a run: a whole number from 1 to 120.' });
    const change = settingsChange(bot, { ...form, name: 'X' }, false) as Record<string, unknown>; for (const key of ['skills', 'folder', 'avatar', 'apps', 'directory']) expect(change).not.toHaveProperty(key);
  });
  it('confirms Full access only when a level is raised to it, and sends the confirmation only once the person gave it', () => {
    const form = settingsFormOf(bot); expect(raisesToFull(bot, form)).toBe(false); expect(raisesToFull(bot, { ...form, permissions: 'full' })).toBe(true); expect(raisesToFull(bot, { ...form, routineLevel: 'full' })).toBe(true);
    expect(raisesToFull({ ...bot, permissions: 'full' }, { ...form, permissions: 'full' })).toBe(false);
    expect(settingsChange(bot, { ...form, permissions: 'full' }, false)).toEqual({ action: 'bot-update', botId: 'bot-1', permissions: 'full' });
    expect(settingsChange(bot, { ...form, permissions: 'full' }, true)).toEqual({ action: 'bot-update', botId: 'bot-1', permissions: 'full', confirmFull: true });
    expect(settingsChange(bot, { ...form, name: 'Y' }, true)).not.toHaveProperty('confirmFull');
  });
  it('is read by a watch-only phone, with where to change that, and is not drawn before it is read', () => {
    expect(renderToStaticMarkup(<BotSettingsScreen botId="bot-1" canRun={false} manage={async () => true} approve={async () => true} onBack={() => {}} onRun={() => {}} locked="Changing bots needs Can start and stop agents." />)).toBe('<p class="dim">Loading…</p>');
    const asked = renderToStaticMarkup(<Confirm text={`Give Vera Full access? ${FULL_NOTE}`} yes="Yes, give Full access" no="Keep it as it was" onYes={() => {}} onNo={() => {}} />);
    expect(asked).toContain('role="group"'); expect(asked).toContain('never asks: any command, any file'); expect(asked).toContain('>Yes, give Full access</button>');
  });
});

describe('a bot’s skills (docs/bots.md, section 24.9)', () => {
  const triage = bot.skills[0]; const nova = { name: 'Nova', description: '', instructions: 'Steps.' };
  it('asks to add or to edit by the skill’s name, trimmed, and says what to fix first: the Bots page’s limits, and 20 skills', () => {
    expect(skillManage('bot-1', undefined, { ...nova, name: ' Nova ' }, [triage])).toEqual({ action: 'skill-save', botId: 'bot-1', skill: nova });
    expect(skillManage('bot-1', 'Triage', { name: 'Sorting', description: 'd', instructions: 'x' }, [triage])).toEqual({ action: 'skill-save', botId: 'bot-1', replaces: 'Triage', skill: { name: 'Sorting', description: 'd', instructions: 'x' } });
    expect(skillManage('bot-1', 'Triage', triage, [triage])).toMatchObject({ action: 'skill-save' });
    expect(skillManage('bot-1', undefined, { ...nova, name: ' ' }, [])).toEqual({ problem: 'Give the skill a name.' }); expect(skillManage('bot-1', undefined, { ...nova, instructions: ' ' }, [])).toEqual({ problem: 'Write the skill’s steps and rules.' });
    expect(skillManage('bot-1', undefined, { ...nova, instructions: 'x'.repeat(20_001) }, [])).toEqual({ problem: 'A skill’s text is at most 20,000 characters.' }); expect(skillManage('bot-1', undefined, { ...nova, description: 'x'.repeat(501) }, [])).toEqual({ problem: 'When to use it is at most 500 characters.' });
    expect(skillManage('bot-1', undefined, { ...nova, name: 'Triage' }, [triage])).toEqual({ problem: 'This bot already has a skill of that name.' });
    const full = Array.from({ length: 20 }, (_item, at) => ({ ...nova, name: `S${at}` })); expect(skillManage('bot-1', undefined, nova, full)).toEqual({ problem: 'A bot keeps up to 20 skills. Remove one first.' }); expect(skillManage('bot-1', 'S3', { ...nova, name: 'S3' }, full)).toMatchObject({ action: 'skill-save' });
  });
  it('draws each skill with its text as plain text, and Edit and Remove only for a phone that may start and stop agents', () => {
    const draw = (canRun: boolean, removing: string | null = null) => renderToStaticMarkup(<SkillList skills={[triage]} canRun={canRun} busy={false} removing={removing} setRemoving={() => {}} onEdit={() => {}} onRemove={() => {}} />);
    const mine = draw(true); expect(mine).toContain('<strong>Triage</strong>'); expect(mine).toContain('Sorts issues'); expect(mine).toContain('Label each issue &lt;b&gt;first&lt;/b&gt;.'); expect(mine).toContain('aria-label="Edit the skill Triage"'); expect(mine).toContain('aria-label="Remove the skill Triage"');
    const watching = draw(false); expect(watching).toContain('Label each issue &lt;b&gt;first&lt;/b&gt;.'); expect(watching).not.toContain('Edit the skill'); expect(watching).not.toContain('Remove the skill');
    expect(draw(true, 'Triage')).toContain('aria-label="Remove the skill Triage?"'); expect(renderToStaticMarkup(<SkillList skills={[]} canRun busy={false} removing={null} setRemoving={() => {}} onEdit={() => {}} onRemove={() => {}} />)).toContain('None yet.');
    const form = renderToStaticMarkup(<SkillEditor skill={triage} set={() => {}} />); expect(form).toContain('maxLength="20000"'); expect(form).toContain('maxLength="500"'); expect(form).toContain('maxLength="80"');
  });
  it('draws an offered skill in full to every phone, with Approve and Edit first only for one that may start and stop agents', () => {
    const offer = { routineId: 'r-1', routine: 'Morning check', skill: { name: 'Morning check', description: 'How ops does it.', instructions: 'Check the board.\nThen wait.' } };
    const draw = (canRun: boolean) => renderToStaticMarkup(<OfferedSkills offered={[offer]} canRun={canRun} busy={false} locked="Changing bots needs Can start and stop agents." onApprove={() => {}} onEdit={() => {}} />);
    const mine = draw(true); expect(mine).toContain('Skills it offers'); expect(mine).toContain('Check the board.\nThen wait.'); expect(mine).toContain('aria-label="Approve the skill from Morning check"'); expect(mine).toContain('aria-label="Edit the skill from Morning check first"'); expect(mine).not.toContain('Changing bots needs');
    const watching = draw(false); expect(watching).toContain('Check the board.'); expect(watching).not.toContain('>Approve<'); expect(watching).toContain('Changing bots needs Can start and stop agents.');
    expect(renderToStaticMarkup(<OfferedSkills offered={[]} canRun busy={false} locked="" onApprove={() => {}} onEdit={() => {}} />)).toBe('');
  });
});

describe('a routine’s form', () => {
  it('turns each schedule into the cron the computer takes, and back', () => {
    const at = (when: 'daily' | 'weekdays' | 'hourly' | 'minutes' | 'cron', more = {}) => routineManage('bot-1', undefined, { ...routineFormOf(undefined, 'Europe/London'), name: 'N', instruction: 'Do it.', when, ...more });
    expect(at('weekdays', { time: '07:30' })).toMatchObject({ action: 'routine-save', botId: 'bot-1', trigger: { kind: 'schedule', cron: '30 7 * * 1-5', timezone: 'Europe/London' }, target: 'fresh', notify: 'important' });
    expect(at('daily')).toMatchObject({ trigger: { cron: '0 8 * * *' } }); expect(at('hourly', { minute: '15' })).toMatchObject({ trigger: { cron: '15 * * * *' } }); expect(at('minutes', { every: '30' })).toMatchObject({ trigger: { cron: '*/30 * * * *' } }); expect(at('cron', { cron: '0 9 1 * *' })).toMatchObject({ trigger: { cron: '0 9 1 * *' } });
    expect(routineFormOf(morning)).toMatchObject({ when: 'weekdays', time: '08:00', timezone: 'Europe/London', name: 'Morning check' }); expect(routineFormOf({ ...morning, trigger: { kind: 'schedule', cron: '0 9 1 * *', timezone: 'UTC' } })).toMatchObject({ when: 'cron', cron: '0 9 1 * *' });
    expect(routineManage('bot-1', 'r-1', routineFormOf(morning))).toMatchObject({ routineId: 'r-1', trigger: { cron: '0 8 * * 1-5' } });
  });
  it('takes GitHub repositories and events, and says what is missing; it makes no webhook routine', () => {
    const github = { ...routineFormOf(undefined), name: 'PRs', instruction: 'Review.', when: 'github' as const, repos: 'acme/app, acme/web\nacme/docs', events: ['pr-opened' as const] };
    expect(routineManage('bot-1', undefined, github)).toMatchObject({ trigger: { kind: 'github', repos: ['acme/app', 'acme/web', 'acme/docs'], events: ['pr-opened'] } });
    expect(routineManage('bot-1', undefined, { ...github, repos: ' ' })).toEqual({ problem: 'Name at least one repository, as owner/name.' }); expect(routineManage('bot-1', undefined, { ...github, events: [] })).toEqual({ problem: 'Choose at least one event.' });
    expect(routineManage('bot-1', undefined, { ...github, name: '' })).toEqual({ problem: 'Give the routine a name.' }); expect(routineManage('bot-1', undefined, { ...routineFormOf(undefined), name: 'x', instruction: 'y', timezone: 'Nowhere/Land' })).toEqual({ problem: 'Choose a time zone such as Europe/London.' });
    expect(routineFormOf({ ...morning, trigger: { kind: 'webhook' } }).when).toBe('daily'); expect(JSON.stringify(routineManage('bot-1', undefined, github))).not.toContain('webhook');
  });
  it('offers only where the bot’s agent can run a routine, and no webhook among the ways to start one', () => {
    const html = (engine: RemoteBotSettings['engine']) => renderToStaticMarkup(<RoutineEditor form={routineFormOf(undefined)} set={() => {}} engine={engine} />);
    expect(html('claude')).toContain('A fresh run each time'); expect(html('gemini')).not.toContain('A fresh run each time'); expect(html('gemini')).toContain('In its chat'); expect(html('gemini')).toContain('As a task in a new channel');
    // Saved with the place the form shows: a new routine's own, a fresh run, is none of a Gemini CLI bot's or another agent's.
    const made = (engine: RemoteBotSettings['engine']) => routineManage('bot-1', undefined, { ...routineFormOf(undefined), name: 'N', instruction: 'Do it.' }, engine);
    expect(made('claude')).toMatchObject({ target: 'fresh' }); for (const engine of ['gemini', 'custom'] as const) expect(made(engine)).toMatchObject({ target: 'chat' });
    expect(html('claude').toLowerCase()).not.toContain('webhook'); expect(html('claude')).toContain('Tell me'); expect(html('claude')).toContain('Important things');
    expect(renderToStaticMarkup(<RoutineEditor form={{ ...routineFormOf(undefined), when: 'github' }} set={() => {}} engine="claude" />)).toContain('An issue is opened');
  });
  it('lists a routine’s own runs, with Run again for a phone that may start agents and no Run again for one that may not', () => {
    const run = (id: string, routineId: string, result: string): RemoteBotRun => ({ id, routineId, trigger: 'Schedule', at: '2026-12-15T08:00:00.000Z', result, note: result === 'failed' ? 'It could not start.' : '' });
    const runs = [run('a', 'r-1', 'done'), run('b', 'r-2', 'failed'), run('c', 'r-1', 'failed')];
    const may = renderToStaticMarkup(<RunList runs={runs} routine={morning} canRun paused={false} onAgain={() => {}} />); expect(may).toContain('Runs of Morning check'); expect(may).toContain('Done'); expect(may).toContain('class="run-failed">Failed'); expect(may.match(/<li /g)).toHaveLength(2); expect(may).toContain('>Run again</button>');
    expect(renderToStaticMarkup(<RunList runs={runs} routine={morning} canRun paused onAgain={() => {}} />)).toContain('disabled=""'); expect(renderToStaticMarkup(<RunList runs={runs} routine={morning} canRun={false} paused={false} onAgain={() => {}} />)).not.toContain('Run again');
    expect(renderToStaticMarkup(<RunList runs={[]} routine={morning} canRun paused={false} onAgain={() => {}} />)).toContain('It has not run yet.');
  });
});

describe('teams and bots, and quiet hours', () => {
  const team = { key: 'tabc', name: 'App', lead: 'lead-1' }; const members = [{ id: 'lead-1', name: 'Scout' }, { id: 'bot-1', name: 'Vera' }];
  it('adds a bot by role or as a copy, offers Team lead only while the team has none, and needs a name', () => {
    const html = (hasLead: boolean) => renderToStaticMarkup(<AddBotForm team={team} bots={members} hasLead={hasLead} manage={async () => true} close={() => {}} />);
    expect(html(true)).not.toContain('Team lead:'); expect(html(false)).toContain('Team lead:'); expect(html(true)).toContain('Reviewer:'); expect(html(true)).toContain('A copy of Vera'); expect(html(true)).toContain('disabled=""');
  });
  it('shows the team’s tools and each bot’s Settings and Remove, asks before removing, and shows a watch-only phone only Settings', () => {
    const tools = renderToStaticMarkup(<TeamTools team={team} bots={members} manage={async () => true} adding={false} setAdding={() => {}} />);
    expect(tools).toContain('>Add a bot</button>'); expect(tools).toContain('aria-label="Who leads App"'); expect(tools).toContain('>Remove the team</button>'); expect(renderToStaticMarkup(<TeamTools team={team} bots={members} manage={async () => true} adding setAdding={() => {}} />)).toContain('Add a bot to App');
    expect(renderToStaticMarkup(<BotTools bot={members[1]} canRun manage={async () => true} openSettings={() => {}} />)).toContain('aria-label="Remove Vera"');
    const watch = renderToStaticMarkup(<BotTools bot={members[1]} canRun={false} manage={async () => true} openSettings={() => {}} />); expect(watch).toContain('aria-label="Vera settings"'); expect(watch).not.toContain('Remove');
  });
  it('draws the list as it was without the tools, and with them only for a phone that may change bots', () => {
    const data: RemoteBots = { pausedAll: false, teams: [{ key: 'tabc', name: 'App', paused: false, lead: null }], bots: [{ id: 'bot-1', name: 'Vera', title: 'Reviewer', avatar: { initial: 'V', color: '#4f8cff' }, agent: 'Claude Code', state: 'idle', paused: false, lastRun: null, nextAt: null, chatSessionId: 's', routines: [], teamKey: 'tabc' }] };
    const draw = (canRun: boolean, withTools: boolean) => renderToStaticMarkup(<BotsList data={data} chats={null} seen={{}} canRun={canRun} act={() => {}} openChannel={() => {}} {...(withTools ? { tools: { manage: async () => true, openSettings: () => {}, adding: null, setAdding: () => {} } } : {})} />);
    expect(draw(true, false)).not.toContain('settings'); expect(draw(true, true)).toContain('Add a bot'); expect(draw(true, true)).toContain('aria-label="Vera settings"'); expect(draw(false, true)).not.toContain('Add a bot'); expect(draw(false, true)).toContain('aria-label="Vera settings"'); expect(draw(false, true)).not.toContain('Remove');
  });
  it('says the quiet hours in words and offers to turn them off only when there are some', () => {
    const quiet = { from: '22:00', to: '07:00', timezone: 'Europe/London' };
    expect(renderToStaticMarkup(<QuietHoursForm quiet={quiet} manage={async () => true} />)).toContain('Bots stay quiet from 22:00 to 07:00 (Europe/London)'); expect(renderToStaticMarkup(<QuietHoursForm quiet={quiet} manage={async () => true} />)).toContain('>Turn off</button>');
    const none = renderToStaticMarkup(<QuietHoursForm quiet={null} manage={async () => true} />); expect(none).toContain('Bots may tell you at any hour.'); expect(none).not.toContain('Turn off');
  });
});
