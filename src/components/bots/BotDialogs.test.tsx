import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotView } from '../../../shared/bots';
import { botTeams } from '../../../shared/bot-teams';
import { AddBotDialog, AddTeamDialog, COPY_NOTE, copyLabel, copySources, CopyToTeamDialog, GEMINI_NOTE, nameProblem, projectLabel, RemoveTeamDialog, removeTeamWords, roleEngine, teamRoles, TeamInboxDialog } from './BotDialogs';
import { BotEditor, botForm } from '../BotsPanel';
import { RemoveBotQuestion } from './BotDesk';
import { BotsPage, pageShows, RECORDS_WORDS, RecordsRepair, teamlessProjects } from './BotsPage';

/** The Bots page's dialogs (docs/bots.md, section 21), as markup: what each offers as it opens, and the rules it shares with the host. */
const view = (id: string, name: string, change: Partial<BotView> = {}) => ({ id, name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: 'C:\\Work\\App' }, instructions: '', facts: [], skills: [], apps: [],
  permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: id, paused: false, routines: [], createdAt: '2026-12-01T00:00:00.000Z', memoryKey: 'bot-x', directory: 'C:\\Work\\App', nextAt: null, state: 'idle', lastRun: null, routineNext: {}, learning: { on: true, pending: 0, offers: [] }, role: 'teammate', ...change }) as unknown as BotView;
const scout = view('a', 'Scout', { title: 'Team lead', role: 'lead', lead: true }); const vera = view('b', 'Vera', { title: 'Reviewer', role: 'reviewer', engine: { engine: 'codex', model: 'gpt-x' } });
const quill = view('c', 'Quill', { title: 'Writer', role: 'writer', engine: { engine: 'gemini', model: '' }, folder: { kind: 'project', directory: 'D:\\Sites\\Academy' } }); const solo = view('d', 'Solo', { folder: { kind: 'own' } });
const record = (id: string, directory: string, lead: string | null = null) => ({ id, directory, paused: false, lead, createdAt: '2026-12-01T00:00:00.000Z' });
const teams = botTeams([scout, vera, quill, solo], [record('t1', 'C:\\Work\\App', 'a'), record('t2', 'E:\\Empty\\Viewer')]);
const [academy, app, viewer, own] = teams; const nothing = async () => null; const agentName = (engine: BotView['engine']) => engine.engine === 'codex' ? 'Codex' : engine.engine === 'gemini' ? 'Gemini CLI' : 'Claude Code';
const labels = (html: string) => [...html.matchAll(/<label class="ui-field">([^<]*)</g)].map((match) => match[1]);
const options = (html: string, field: string) => { const from = html.indexOf(`>${field}<select`); expect(html.slice(from, from + 200), field).toContain(`aria-label="${field}"`); return [...html.slice(from, html.indexOf('</select>', from)).matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((match) => [match[1], match[2]]); };

describe('Add a bot', () => {
  const draw = (team = app, change: Partial<Parameters<typeof AddBotDialog>[0]> = {}) => renderToStaticMarkup(<AddBotDialog team={team} teams={teams} busy={false} agentName={agentName} onAdd={nothing} onWizard={() => {}} onClose={() => {}} {...change} />);
  it('is a modal dialog named by its title, with Start from, the roles, a name and an agent, Cancel and Add a bot', () => {
    const html = draw();
    expect(html).toMatch(/^<dialog class="bot-dialog" aria-labelledby="([^"]+)"><form class="bot-dialog-body" novalidate=""><h2 id="\1">Add a bot<\/h2>/); expect(html).toContain('It joins the App team and works in that project’s folder.');
    expect(labels(html)).toEqual(['Start from', 'Its name', 'Agent it runs on']); expect(html).toContain('<fieldset class="bot-roles"><legend>What will it do?</legend>');
    expect(html).toMatch(/<button type="button" class="quiet-button bot-dialog-other">Start from a ready-made routine<\/button><button type="button" class="button secondary">Cancel<\/button><button class="button primary">Add a bot<\/button><\/div><\/form><\/dialog>$/);
    // Start from: a new bot, or a copy of any bot of another team, named with its role and its team.
    expect(options(html, 'Start from')).toEqual([['', 'A new bot'], ['c', 'A copy of Quill, the writer in Academy'], ['d', 'A copy of Solo, a teammate not in a project']]);
    expect(copySources(teams, app).map((item) => item.bot.id)).toEqual(['c', 'd']); expect(copyLabel({ bot: scout, team: app })).toBe('A copy of Scout, the team lead in App');
  });
  it('offers Team lead only while the team has none, and chooses first the first role the team lacks, with that role’s name and agent', () => {
    // App has a lead and a reviewer: no Team lead, and Tester is chosen, as Tess on Claude Code.
    const html = draw(); const roles = [...html.matchAll(/<input type="radio" name="[^"]*"( checked="")? value="([^"]*)"\/><b>([^<]*)<\/b><span>([^<]*)<\/span>/g)].map((match) => [match[2], Boolean(match[1]), match[3]]);
    expect(roles).toEqual([['reviewer', false, 'Reviewer'], ['tester', true, 'Tester'], ['writer', false, 'Writer'], ['researcher', false, 'Researcher'], ['builder', false, 'Builder'], ['teammate', false, 'Teammate']]);
    expect(html).toContain('<b>Tester</b><span>Runs the checks and tells you what failed and why</span>'); expect(html).toMatch(/<input type="text" aria-label="Its name" maxLength="80" autoComplete="off" aria-describedby="[^"]+" value="Tess"\/>/);
    expect(options(html, 'Agent it runs on')).toEqual([['claude', 'Claude Code'], ['codex', 'Codex'], ['gemini', 'Gemini CLI']]); expect(html).toMatch(/<option value="claude" selected="">Claude Code<\/option>/);
    // A team with no lead and no bots: Team lead is offered, and chosen, as Scout.
    const empty = draw(viewer); expect(empty).toMatch(/checked="" value="lead"\/><b>Team lead<\/b><span>Briefs you each morning and hands work to the right bot<\/span>/); expect(empty).toMatch(/value="Scout"\/>/);
    // A name a bot of the team already has is not offered: the first spare one is.
    expect(draw(botTeams([view('x', 'tess'), scout], [record('t1', 'C:\\Work\\App', 'a')])[0])).toMatch(/checked="" value="reviewer"/);
    expect(draw(botTeams([view('x', 'VERA'), scout], [record('t1', 'C:\\Work\\App', 'a')])[0])).toMatch(/value="Ada"\/>/);
  });
  it('offers the role’s agent only while it is used on this computer, and says what differs for a Gemini CLI bot', () => {
    expect(roleEngine('writer', { claude: true, codex: true, gemini: true })).toBe('claude'); expect(roleEngine('researcher', { claude: true, codex: true, gemini: true })).toBe('claude'); expect(roleEngine('writer', { claude: false, codex: true, gemini: true })).toBe('codex'); expect(roleEngine('reviewer', { claude: false, codex: false, gemini: true })).toBe('gemini');
    expect(roleEngine('reviewer', { claude: false, codex: false, gemini: false })).toBe('codex');
    // Gemini CLI switched off in Settings: it is not offered.
    const off = draw(botTeams([scout, vera, view('t', 'Tess', { role: 'tester' })], [record('t1', 'C:\\Work\\App', 'a')])[0], { use: { claude: true, codex: true, gemini: false } });
    expect(off).toMatch(/checked="" value="writer"/); expect(options(off, 'Agent it runs on')).toEqual([['claude', 'Claude Code'], ['codex', 'Codex']]); expect(off).not.toContain(GEMINI_NOTE);
    // The Writer starts on Claude Code (no role starts on Gemini CLI); Gemini CLI is still there to pick, and the hint comes only then.
    const on = draw(botTeams([scout, vera, view('t', 'Tess', { role: 'tester' })], [record('t1', 'C:\\Work\\App', 'a')])[0]);
    expect(on).toMatch(/<option value="claude" selected="">Claude Code<\/option>/); expect(options(on, 'Agent it runs on').map(([value]) => value)).toContain('gemini'); expect(on).not.toContain(GEMINI_NOTE);
    // Only Claude Code switched off and Gemini CLI on: a role lands on Gemini CLI by necessity, and the hint says what that means.
    const only = draw(viewer, { use: { claude: false, codex: false, gemini: true } }); expect(only).toMatch(/<option value="gemini" selected="">Gemini CLI<\/option>/); expect(only).toContain(`<p class="ui-hint">${GEMINI_NOTE}</p>`); expect(GEMINI_NOTE).toBe('A Gemini CLI bot can also use your own Gemini skills, plugins and MCP servers: Gemini CLI has no way to leave them out. Its routines wait while Trace is closed.');
  });
  it('says a name’s problem under the name, as the host would: none given, or one a bot of the team has, case and spaces aside', () => {
    expect(nameProblem('  ', [])).toBe('Give it a name.'); expect(nameProblem('Vera', ['Scout'])).toBe(''); expect(nameProblem(' vera ', ['Scout', 'VERA'])).toBe('There is already a vera in this team. Pick another name.');
    // The field is tied to its error line, which is a live alert that is empty until there is a problem; nothing is marked invalid before.
    const html = draw(); const id = /aria-describedby="([^"]+)"/.exec(html)![1]; expect(html).toContain(`<span id="${id}" class="bot-field-error" role="alert"></span>`); expect(html).not.toContain('aria-invalid');
  });
});

describe('Add a team', () => {
  const projects = [{ directory: 'C:\\Work\\Hermes', name: 'Hermes' }, { directory: 'D:\\Old\\Hermes', name: 'hermes' }, { directory: 'C:\\Work\\Sightline', name: 'Sightline' }];
  it('lists the projects that have no team, and the bots to begin with: a team lead, nobody, or another team’s roles', () => {
    const html = renderToStaticMarkup(<AddTeamDialog projects={projects} teams={teams} busy={false} onAdd={nothing} onClose={() => {}} />);
    expect(html).toMatch(/^<dialog class="bot-dialog" aria-labelledby="([^"]+)"><form class="bot-dialog-body"><h2 id="\1">Add a team<\/h2>/); expect(labels(html)).toEqual(['Project', 'Bots to begin with']);
    expect(html).toContain('Each project gets its own team. Its bots work in that project’s folder, and what they learn is kept for that project.');
    // Two projects named alike say their folders.
    expect(options(html, 'Project')).toEqual([['C:\\Work\\Hermes', 'Hermes (C:\\Work\\Hermes)'], ['D:\\Old\\Hermes', 'hermes (D:\\Old\\Hermes)'], ['C:\\Work\\Sightline', 'Sightline']]); expect(projectLabel(projects[2], projects)).toBe('Sightline');
    // Teams with bots can be copied by their roles; a team with none, and the bots not in a project, cannot.
    expect(options(html, 'Bots to begin with')).toEqual([['lead', 'A team lead. Add the rest later.'], ['empty', 'Nobody yet'], [academy.key, 'The same roles as Academy: writer'], [app.key, 'The same roles as App: team lead, reviewer']]);
    expect(teamRoles(app)).toBe('team lead, reviewer'); expect(html).toMatch(/<button type="button" class="button secondary">Cancel<\/button><button class="button primary">Add a team<\/button>/);
  });
  it('says so when every project Trace knows has a team, with only Close', () => {
    const html = renderToStaticMarkup(<AddTeamDialog projects={[]} teams={teams} busy={false} onAdd={nothing} onClose={() => {}} />);
    expect(html).toContain('Every project Trace knows already has a team. Open another project in Trace (Projects), then add its team here.'); expect(html).not.toContain('<select'); expect(html).toMatch(/<button type="button" class="button secondary" data-first="true">Close<\/button><\/div>/); expect(html).not.toContain('button primary'); // Close takes the focus: there is nothing else to choose
  });
  it('offers only projects with a folder on this computer and no team, each once, by name', () => {
    const cards = [{ directory: 'C:\\Work\\Zed', name: 'Zed' }, { directory: 'c:/work/app/', name: 'app' }, { directory: null, name: 'Cloud only' }, { directory: 'E:\\Empty\\Viewer', name: 'Viewer' }, { directory: 'C:\\Work\\alpha', name: 'alpha' }, { directory: 'C:/Work/Alpha/', name: 'Alpha' }];
    expect(teamlessProjects(cards, teams)).toEqual([{ directory: 'C:\\Work\\alpha', name: 'alpha' }, { directory: 'C:\\Work\\Zed', name: 'Zed' }]);
    // A copy of a project is not offered, with a bot in it or none: the host would refuse it. The dialog says so.
    expect(teamlessProjects([{ directory: 'c:/work/app-copy', name: 'App-copy' }, cards[0]], teams, ['C:\\Work\\App-copy'])).toEqual([{ directory: 'C:\\Work\\Zed', name: 'Zed' }]);
    const said = 'A copy of a project (a Git worktree) is not listed. Its bots are in the main project’s team.'; const drawn = (copies: boolean) => renderToStaticMarkup(<AddTeamDialog projects={projects} copies={copies} teams={teams} busy={false} onAdd={nothing} onClose={() => {}} />);
    expect(drawn(true)).toContain(said); expect(drawn(false)).not.toContain(said);
  });
});

describe('Copy to a team, Remove this team and Remove a bot', () => {
  it('copies a bot that is not in a project into a team chosen, under a name free there', () => {
    const html = renderToStaticMarkup(<CopyToTeamDialog bot={view('d', 'Vera', { folder: { kind: 'own' } })} teams={teams} busy={false} onAdd={nothing} onClose={() => {}} />);
    expect(html).toContain('>Copy Vera to a team</h2>'); expect(html).toContain(`${COPY_NOTE} Vera itself stays as it is.`); expect(labels(html)).toEqual(['Team', 'Its name there']);
    // Every project's team, the empty one too, never the bots not in a project; Academy is first, where Vera is free.
    expect(options(html, 'Team')).toEqual([[academy.key, 'Academy'], [app.key, 'App'], [viewer.key, 'Viewer']]); expect(html).toMatch(/value="Vera"\/>/); expect(html).toContain('>Copy to this team</button>');
    const none = renderToStaticMarkup(<CopyToTeamDialog bot={solo} teams={[own]} busy={false} onAdd={nothing} onClose={() => {}} />);
    expect(none).toContain('There is no team yet. Add a team for a project first, then copy Solo to it.'); expect(none).not.toContain('button primary');
  });
  it('asks before a team is removed, saying how many bots go with it, with Keep first', () => {
    expect(removeTeamWords(app)).toEqual({ question: 'Remove the App team and its 2 bots?', detail: 'Their chats and routines go with them, and what they learned is retired. You can undo this for a few seconds.', action: 'Remove the team and its 2 bots' });
    expect(removeTeamWords(academy)).toMatchObject({ question: 'Remove the Academy team and its 1 bot?', action: 'Remove the team and its 1 bot' }); expect(removeTeamWords(viewer)).toEqual({ question: 'Remove the Viewer team?', detail: 'It has no bots. You can undo this for a few seconds.', action: 'Remove the team' });
    const html = renderToStaticMarkup(<RemoveTeamDialog team={app} busy={false} onRemove={() => {}} onClose={() => {}} />);
    expect(html).toMatch(/<h2 id="[^"]+">Remove the App team and its 2 bots\?<\/h2>/); expect(html).toMatch(/<button type="button" class="button secondary" data-first="true">Keep<\/button><button type="button" class="button danger">Remove the team and its 2 bots<\/button>/);
  });
  it('asks before a bot is removed, and who leads the team next when the lead goes and others are left', () => {
    const question = (bot: BotView, others: BotView[]) => renderToStaticMarkup(<RemoveBotQuestion bot={bot} others={others} next="" busy={false} onNext={() => {}} onRemove={() => {}} onKeep={() => {}} />);
    const lead = question(scout, [vera]);
    expect(lead).toContain('<div class="bot-confirm" role="group" aria-label="Remove Scout?"><p>Remove Scout? Its chat and its routines go with it, and what it learned is retired. You can undo this for a few seconds.</p>');
    expect(lead).toContain('<label class="ui-field">Who leads the team next?<select aria-label="Who leads the team next?"><option value="" selected="">Nobody for now</option><option value="b">Vera, the reviewer</option></select></label>');
    expect(lead).toMatch(/<button type="button" class="button danger small">Remove Scout<\/button><button type="button" class="button secondary small" autofocus="">Keep<\/button>/);
    // Not the lead, or the only bot: nobody is asked for.
    expect(question(vera, [scout])).not.toContain('<select'); expect(question(scout, [])).not.toContain('<select');
  });
});

describe('a record file that cannot be read', () => {
  it('says what it means meanwhile, and offers one way to put it right, which asks first and says what is lost', () => {
    const banner = (file: 'teams' | 'removed', asking: boolean) => renderToStaticMarkup(<RecordsRepair file={file} busy={false} asking={asking} onAsk={() => {}} onKeep={() => {}} onReset={() => {}} />);
    const teamsBanner = banner('teams', false);
    expect(teamsBanner).toMatch(/^<div class="ui-banner warning bot-repair" role="status">/); expect(teamsBanner).toContain('bot-teams.json'); expect(teamsBanner).toContain('scheduled routines of bots in projects are not run, because Trace cannot tell which teams are paused');
    expect(teamsBanner).toContain('<button type="button" class="button secondary small">Start again with empty records</button>'); expect(teamsBanner).not.toContain('confirm-step');
    const asking = banner('teams', true); expect(asking).toContain('role="group" aria-label="Start again with empty team records? Every team’s pause, its lead and each bot’s role are lost'); expect(asking).toContain('kept in Trace’s storage folder (config-backups)'); expect(asking).toContain('>Start again</button>'); expect(asking).toContain('>Keep</button>'); expect(asking).not.toContain('Start again with empty records</button>');
    expect(banner('removed', false)).toContain('bot-removed.json'); expect(banner('removed', false)).toContain('no bot, team or routine can be removed with Undo');
    expect(RECORDS_WORDS.removed.question).toBe('Start again with an empty list? Whatever was removed in the last seconds and could still be brought back stays removed. The file as it is now is kept in Trace’s storage folder (config-backups).');
  });
});

describe('renaming a bot in All settings', () => {
  it('says a name another bot of the team has under the name, as Add a bot does, with the field marked and tied to it', () => {
    const editor = (nameError?: string) => renderToStaticMarkup(<BotEditor form={botForm(vera)} setForm={() => {}} agents={[]} busy={false} nameError={nameError} onSave={() => {}} onCancel={() => {}} />);
    const plain = editor(); expect(plain).toContain('<input aria-label="Bot name" required="" maxLength="80" aria-describedby="bot-name-error"'); expect(plain).toContain('<span id="bot-name-error" class="bot-field-error" role="alert"></span>'); expect(plain).not.toContain('aria-invalid');
    const refusedName = editor('There is already a Scout in this team. Pick another name.');
    expect(refusedName).toContain('<input aria-label="Bot name" required="" maxLength="80" aria-invalid="true" aria-describedby="bot-name-error"'); expect(refusedName).toContain('<span id="bot-name-error" class="bot-field-error" role="alert">There is already a Scout in this team. Pick another name.</span>');
  });
});

describe('the page with teams that have no bots', () => {
  it('shows the teams once there is a team, even one with no bots yet', () => {
    expect(pageShows(true, false, 0, 0)).toBe('none'); expect(pageShows(true, false, 0, 1)).toBe('teams'); expect(pageShows(true, false, 2)).toBe('teams'); expect(pageShows(false, true, 0, 3)).toBe('unread');
    expect(typeof BotsPage).toBe('function');
  });
  it('draws the dialogs with the shared tokens: a card over a scrim, the roles as a set of cards, one column where it is narrow', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/bots.css'), 'utf8');
    expect(css).toContain('.bot-dialog::backdrop { background: var(--tr-scrim); }'); expect(css).toMatch(/\.bot-dialog \{[^}]*border-radius: var\(--tr-r-overlay\)[^}]*background: var\(--tr-surface\)/);
    expect(css).toContain('.bot-role:has(input:checked) { border-color: var(--tr-accent); background: var(--tr-accent-soft); }'); expect(css).toContain('.bot-role:has(input:focus-visible) { outline: 2px solid var(--tr-accent); outline-offset: 2px; }');
    expect(css).toContain('@media (max-width: 600px) { .bot-roles, .bot-dialog-two { grid-template-columns: minmax(0, 1fr); } }');
    // The chosen role is marked by more than its colour, and a wrong name by more than its border: its words.
    expect(css).toMatch(/\.bot-role:has\(input:checked\)::after \{/); expect(css).toContain('.bot-field-error:empty { display: none; }');
  });
});

describe('A team’s inbox folder', () => {
  const draw = (inbox: Parameters<typeof TeamInboxDialog>[0]['inbox']) => renderToStaticMarkup(<TeamInboxDialog team={app} inbox={inbox} busy={false} onSet={nothing} onPick={async () => null} onClose={() => {}} />);
  it('says what it is, that the file is outside text, and offers to choose a folder when it is off', () => {
    const html = draw(undefined);
    expect(html).toContain('Inbox folder for the App team'); expect(html).toContain('given to the team lead as work'); expect(html).toContain('anyone with access to that folder can write to'); expect(html).toContain('It is off.');
    expect(html).toContain('Choose a folder'); expect(html).not.toContain('Turn it off');
  });
  it('shows the folder, its problem and the last requests with how they ended, and offers to turn it off', () => {
    const html = draw({ team: 't1', folder: 'G:\\Inbox', problem: 'Scout is paused, so requests wait in the folder.', recent: [{ name: 'a.md', at: '2026-12-15T12:00:00.000Z', state: 'done', report: 'a.md' }, { name: 'b.txt', at: '2026-12-15T12:05:00.000Z', state: 'taken' }] });
    expect(html).toContain('G:\\Inbox'); expect(html).toContain('Scout is paused'); expect(html).toContain('<b>a.md</b> <span>Done</span><span>, report a.md</span>'); expect(html).toContain('<b>b.txt</b> <span>Working</span>');
    expect(html).toContain('Turn it off'); expect(html).toContain('Choose another folder');
  });
});
