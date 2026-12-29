import { useBotWindow, botsWindow } from '../../state/bot-window';
import { memo, useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { BellRing, Bot as BotIcon, Ellipsis, Pause, Play, Plus, Square } from 'lucide-react';
import { type BotData, type BotEngine, type BotSaved, type BotSkill, type BotView, type Routine } from '../../../shared/bots';
import { botRole, DEFAULT_ROLE } from '../../../shared/bot-roles';
import { chatDoing, type BotChatView } from '../../../shared/bot-chat';
import { useBotChats } from '../../state/bot-chats';
import { useBotRooms } from '../../state/bot-rooms';
import { TeamRoom } from './TeamRoom';
import { BotTalk, roleAsks, RunNowRow, runMessage } from './BotTalk';
import { jumpToChannel } from '../shell/StatusBar';
import { useWorkspaceStore } from '../../state/workspace-store';
import { calledBots, copyNotes, botDoing, botDoingKind, botTeamKey, botTeams, botWaiting, countWords, DOING_WORD, memberLabel, OWN_TEAM, teamFolder, teamNeeds, teamPausedWords, teamWords, type BotTeam } from '../../../shared/bot-teams';
import { localZone } from '../../../shared/cron';
import { botAct, botLearn, botRunNow, loadShown, selectBot, selectMember, selectTeam, shownBots, TEAM_OVERVIEW, useBotStore, type BotStore, type BotTab } from '../../state/bot-store';
import { showNotice } from '../../state/page-notice';
import { removeWithUndo } from '../../runtime/bot-remove';
import { botForm, botSave, PAUSED_ALL_RUN, pausedNote, RESULT, routineForm, routineSave, runName, triggerWords, when } from '../BotsPanel';
import { MenuButton } from '../shell/MenuButton';
import { focusLost, focusSoon } from '../focus-return';
import { BotDesk, BotFace, TeamDesk, TeamMark, TeamSections, whileBusy, type BotActions } from './BotDesk';

/**
 * The Bots page's teams (docs/bots.md, section 20): at the left a rail of teams, one for each project folder; the
 * chosen team's roster; the chosen bot, or the team's overview; and the details beside it (BotDesk.tsx). The page's
 * widths are its own box's (container queries in styles/bots.css), since it stands inside Trace's top and status bars.
 */
/** The sheets the page keeps from before (BotsPage.tsx): a bot's settings, a routine, its runs, a skill offered, and a webhook's secret shown once. */
export interface BotSheets { /** The dialogs of section 21 (Remove this team asks first, saying how many bots go), and the wizard of ready-made routines. */ addTeam(): void; addBot(team: BotTeam<BotView>): void; copyToTeam(bot: BotView): void; removeTeam(team: BotTeam<BotView>): void; inboxTeam(team: BotTeam<BotView>): void; newBot(): void; settings(bot: BotView): void; editRoutine(bot: BotView, routine: Routine): void; newRoutine(bot: BotView): void; history(bot: BotView): void; openChat(bot: BotView): void;
  review(bot: Pick<BotView, 'id' | 'name'>, routineId: string, routine: string, skill: BotSkill): void; setSecret(secret: NonNullable<BotSaved['secret']>): void }

/** While a bot's details lie over the page, what is under them is out of reach of Tab, the pointer and a screen reader (React 18 passes `inert` through as written). */
export const under = (covered: boolean): { inert?: '' } => covered ? { inert: '' } : {};
/** Whether a key was typed into a field: the roster's keys (Alt with an arrow) are the field's own there. */
export const inField = (target: { closest?: (selector: string) => unknown } | null) => Boolean(target?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
/** A bot's three facts, each a way into that part of its details: its routines, its latest work and its memory. */
export function botFacts(bot: BotView, learned: BotStore['learned'][string] | undefined, local: string): { tab: BotTab; label: string; value: string; detail: string }[] {
  const on = bot.routines.filter((routine) => !routine.paused); const next = on.find((routine) => bot.routineNext[routine.id] && bot.routineNext[routine.id] === bot.nextAt) ?? on[0];
  const last = bot.lastRun; const waiting = bot.learning?.pending ?? 0; const offers = botWaiting(bot) - waiting; const lessons = learned?.items.filter((item) => item.kind === 'lesson' && item.status === 'saved').length;
  return [
    { tab: 'routines', label: 'Routines', value: on.length ? countWords(on.length, 'routine') : 'None yet',
      detail: next ? `Next: ${next.name}. ${bot.routineNext[next.id] ? when(bot.routineNext[next.id]!) : triggerWords(next, local)}` : bot.routines.length ? 'Every routine is switched off.' : 'Routines are jobs it does without being asked.' },
    { tab: 'work', label: 'Work', value: last ? runName(bot, last) : 'Nothing yet', detail: last ? `${RESULT[last.result]}. ${when(last.endedAt ?? last.startedAt ?? last.at)}` : 'Each run of a routine is listed under Work.' },
    { tab: 'memory', label: 'Memory', value: sentence([lessons === undefined ? '' : countWords(lessons, 'lesson'), countWords(bot.skills.length, 'skill')].filter(Boolean).join(', ')),
      detail: waiting ? `${waiting === 1 ? 'One lesson is' : `${waiting} lessons are`} waiting for your approval.` : offers ? `${offers === 1 ? 'A skill is' : `${offers} skills are`} offered for you to review.` : bot.learning?.on === false ? 'Learning from runs is off.' : 'Lessons that came from GitHub, another program or a Daily standup wait for your approval.' },
  ];
}

export interface BotTeamsViewProps { teams: BotTeam<BotView>[]; team: BotTeam<BotView>; bot: BotView | null; data: Pick<BotData, 'bots' | 'pausedAll'>; learned: BotStore['learned']; runs: BotStore['runs'];
  tab: BotTab; panelOpen: boolean; busy: boolean; started: BotStore['started']; local: string; jobDraft?: string; agentName: (engine: BotEngine) => string; actions: BotActions;
  /** Bots' chats the host runs (state/bot-chats.ts), by session id; their unread replies, by bot id; and the sessions that are channels in the workspace (a bot's chat still a tile). */
  chats?: Record<string, BotChatView>; unread?: Record<string, number>; tiles?: ReadonlySet<string>;
  /** Team rooms' replies not read yet (state/bot-rooms.ts), by team key. */ roomUnread?: Record<string, number>;
  /** What the team's overview ends with: the page's How this works. */ how?: ReactNode; rootRef?: Ref<HTMLDivElement>; onKeyDown?: (event: KeyboardEvent) => void }

/** The rail: a team for each project, each named with how many bots it has, how many work now and what waits for the person (lessons, skills offered, bots with something wrong). */
function TeamRail({ teams, team, actions, covered, chats = {}, unread = {}, roomUnread = {} }: Pick<BotTeamsViewProps, 'teams' | 'team' | 'actions' | 'chats' | 'unread' | 'roomUnread'> & { covered: boolean }) {
  return <nav className="bot-rail" aria-label="Teams, one for each project" {...under(covered)}><h2>Teams</h2>
    {teams.map((item) => {
      // A bot's chat waiting for an approval needs the person as much as a lesson does; a reply not read yet is quieter: a dot, and words.
      const waiting = item.bots.filter((bot) => chatDoing(chats[bot.chatSessionId])?.kind === 'needs').length; const needs = teamNeeds(item) + waiting; const fresh = item.bots.reduce((sum, bot) => sum + (unread[bot.id] ?? 0), 0) + (roomUnread[item.key] ?? 0);
      const label = [`${item.name}, ${teamWords(item)}`, waiting ? `${countWords(waiting, 'chat')} waiting for you` : '', fresh ? `${fresh} new` : ''].filter(Boolean).join(', ');
      return <button key={item.key} type="button" className="bot-rail-team" data-team={item.key} aria-current={item.key === team.key ? 'true' : undefined} aria-label={label} title={item.directory !== null ? `${label}. ${item.directory}` : label} onClick={() => actions.pickTeam(item.key)}>
      <span className="bot-rail-mark" aria-hidden="true">{item.key === OWN_TEAM ? <BotIcon size={16} /> : item.name.trim().charAt(0).toUpperCase() || '?'}</span><span className="bot-rail-name">{item.name}</span>
      {needs > 0 && <span className="bot-rail-count" aria-hidden="true"><span className="ui-count waiting">{needs}</span></span>}
      {fresh > 0 && item.key !== team.key && <span className="bot-rail-new" aria-hidden="true" />}</button>; })}
    <button type="button" className="bot-rail-team add" data-team-add aria-label="Add a team" title="Add a team, for a project that has none" onClick={actions.addTeam}><span className="bot-rail-mark" aria-hidden="true"><Plus size={16} /></span><span className="bot-rail-name">Add a team</span></button>
  </nav>;
}
/**
 * The roster: the team's overview, then each bot with its picture, name, title and what it is doing, in words. In a narrow
 * page the pictures, short names and one word of what each is doing show (never the dot's colour alone); each button keeps its whole name.
 */
function TeamRoster({ team, bot, data, actions, covered, chats = {}, unread = {}, roomUnread = {} }: Pick<BotTeamsViewProps, 'team' | 'bot' | 'data' | 'actions' | 'chats' | 'unread' | 'roomUnread'> & { covered: boolean }) {
  const words = teamWords(team); const project = team.key !== OWN_TEAM; const count = team.bots.length;
  // A project's team has a Team room (docs/bots.md, section 23); bots not in a project are no team, so theirs stays an overview.
  const first = project ? 'Team room' : 'Team overview'; const roomNew = project ? roomUnread[team.key] ?? 0 : 0; const firstLabel = [`${first}, ${words}`, roomNew ? `${roomNew} new` : ''].filter(Boolean).join(', ');
  return <nav className="bot-roster" aria-label={`The ${team.name} team`} {...under(covered)}>
    <div className="bot-team-head"><div className="bot-team-title"><h2 title={team.directory ?? team.name}>{team.name}</h2><p>{data.pausedAll ? 'Every bot is paused' : team.paused ? `The team is paused, ${countWords(count, 'bot')}` : words}</p></div>
      {project && <MenuButton className="bot-team-menu" buttonClassName="icon-button" ariaLabel="Team actions" title="Team actions" label={<Ellipsis aria-hidden="true" />} items={[
        { label: team.paused ? 'Resume the team' : 'Pause the team', onSelect: () => actions.pauseTeam(team, !team.paused) }, { label: 'Inbox folder…', onSelect: () => actions.inboxTeam(team) }, { label: 'Remove this team', onSelect: () => actions.removeTeam(team) }]} />}</div>
    <div className="bot-roster-list">
      <button type="button" className="bot-member" data-member={TEAM_OVERVIEW} aria-current={bot ? undefined : 'true'} aria-label={firstLabel} title={firstLabel} onClick={() => actions.go(TEAM_OVERVIEW)}>
        <TeamMark size="large" /><span className="bot-member-who"><b>{first}</b><span className="bot-member-doing">{project ? 'Everyone, in one conversation' : 'Everyone, at a glance'}</span></span><span className="bot-member-short">{project ? 'Room' : 'Team'}</span>
        {teamNeeds(team) > 0 && <span className="ui-count waiting" aria-hidden="true">{teamNeeds(team)}</span>}
        {/* Results in the room not read yet: the quiet count a bot's row has for its chat. */}
        {roomNew > 0 && <span className="ui-count done bot-member-new" aria-hidden="true">{roomNew}</span>}</button>
      {count > 0 && <h3>Bots</h3>}
      {calledBots(team.bots).map((item) => { const said = chatDoing(chats[item.chatSessionId]); const doing = said && item.state !== 'paused' && item.state !== 'running' ? said.text : botDoing(item, data.pausedAll); const kind = said && item.state !== 'paused' && item.state !== 'running' ? said.kind : botDoingKind(item);
        // Replies in its chat the person has not read yet: a quiet count, and in its name.
        const fresh = unread[item.id] ?? 0; const label = [memberLabel(item, doing), fresh ? `${fresh} new` : ''].filter(Boolean).join(', ');
        return <button key={item.id} type="button" className="bot-member" data-member={item.id} aria-current={item.id === bot?.id ? 'true' : undefined} aria-label={label} title={label} onClick={() => actions.go(item.id)}>
        <BotFace bot={item} doing={kind} /><span className="bot-member-who"><span className="bot-member-name"><b>{item.name}</b>{item.title.trim() && <span>{item.title}</span>}</span><span className={`bot-member-doing ${kind}`}>{doing}</span></span><span className="bot-member-short">{item.name}</span><span className={`bot-member-state ${kind}`}>{DOING_WORD[kind]}</span>
        {kind === 'needs' && <BellRing className="bot-needs-bell" size={15} aria-hidden="true" />}
        {fresh > 0 && <span className="ui-count done bot-member-new" aria-hidden="true">{fresh}</span>}</button>; })}
    </div>
    {/* Add a bot joins this project's team (a role, or a copy); bots not in a project are made by the wizard, which chooses their folder. */}
    <div className="bot-roster-foot">{project ? <button type="button" className="button secondary" data-bot-add aria-keyshortcuts="N" aria-label="Add a bot" title="Add a bot to this team (N)" onClick={() => actions.addBot(team)}><Plus aria-hidden="true" /><span>Add a bot</span></button>
      : <button type="button" className="button secondary" data-bot-add aria-keyshortcuts="N" aria-label="New bot" title="New bot, from a ready-made routine (N)" onClick={actions.newBot}><Plus aria-hidden="true" /><span>New bot</span></button>}</div>
  </nav>;
}
/**
 * A bot in the page's middle (docs/bots.md, section 22): its header (Stop while it works, Pause or Resume, Details), then its
 * conversation (BotTalk.tsx), which its intro leads: who it is, its three facts, questions for its role and Run now.
 */
function BotMain({ bot, team, data, learned, panelOpen, busy, started, local, actions, chats, unread, tiles }: BotTeamsViewProps & { bot: BotView }) {
  const chat = chats?.[bot.chatSessionId];
  const doing = chatDoing(chat)?.text ?? botDoing(bot, data.pausedAll); const kind = chatDoing(chat)?.kind ?? botDoingKind(bot); const paused = pausedNote(bot, data.pausedAll); const held = data.pausedAll || bot.state === 'paused';
  // Only a pause of the bot or its team holds its chat; Pause all holds routines and leaves chats open (docs/bots.md, section 7).
  // Held by the team its folder names without proof (section 21.1): that team is resumed, not the one shown here.
  const elsewhere = Boolean(bot.teamPaused && !bot.paused && !team.paused && bot.copyNote);
  const chatHeld = bot.paused || bot.teamPaused ? { reason: bot.paused ? `${bot.name} is paused. Resume it to talk to it.` : elsewhere ? bot.copyNote! : `${bot.name}’s team is paused. Resume the team to talk to it.`,
    action: elsewhere ? undefined : <button type="button" className="button secondary small" {...whileBusy(busy)} onClick={() => bot.paused ? actions.pause(bot) : actions.pauseTeam(team, false)}><Play aria-hidden="true" />{bot.paused ? 'Resume' : 'Resume the team'}</button> } : undefined;
  const working = bot.state === 'running' || Boolean(chat?.busy);
  const role = bot.role && bot.role !== DEFAULT_ROLE ? botRole(bot.role) : null;
  const intro = (ask?: (text: string) => void) => <>
    <div className="bot-intro-top"><BotFace bot={bot} size={48} doing={kind} /><div><h3>{[bot.name, bot.title.trim()].filter(Boolean).join(', ')}</h3>
      {role && <p>{role.what}</p>}
      {/* Its instructions are its job, read under About: a line of them here read as a description of the bot. Only a bot with none says so, with the way to write them. */}
      {!bot.instructions.trim() && <p>No job written yet. <button type="button" className="quiet-button small" onClick={() => actions.openTab('about')}>Write its job under About</button></p>}</div></div>
    <div className="bot-facts">{botFacts(bot, learned[bot.id], local).map((fact) => <button key={fact.tab} type="button" className="bot-fact" onClick={() => actions.openTab(fact.tab)}><span className="bot-fact-label">{fact.label}</span><span className="bot-fact-value">{fact.value}</span><span className="bot-fact-detail">{fact.detail}</span></button>)}</div>
    {paused && <p className="ui-hint">{paused}</p>}
    {/* Questions for its role (shared/bot-roles.ts), each sent as it is pressed; off, with the reason, while the bot is paused. */}
    {ask && <div className="bot-asks" role="group" aria-label={`Ask ${bot.name}`}><span className="bot-asks-lead">Ask {bot.name}</span>
      {roleAsks(bot).map((question) => <button key={question} type="button" className="button secondary small" disabled={Boolean(chatHeld)} title={chatHeld?.reason} onClick={() => ask(question)}>{question}</button>)}</div>}
    <RunNowRow bot={bot} held={held} busyProps={whileBusy(busy)} title={data.pausedAll ? 'Every bot is paused: resume them to run' : held ? 'It is paused: resume it to run' : undefined} onRun={(item) => actions.runNow(bot, item)} />
    {data.pausedAll && bot.routines.length > 0 && <p className="ui-hint" role="status">{PAUSED_ALL_RUN}</p>}
    {started && bot.routines.some((item) => item.id === started.routineId) && <p className="ui-hint" role="status">{started.text}</p>}
  </>;
  return <section className="bot-main" aria-label={bot.name} {...under(panelOpen)}>
    <header className="bot-main-head"><BotFace bot={bot} doing={kind} /><div className="bot-main-title"><h2 tabIndex={-1} data-bot-fallback>{bot.name}</h2><p>{[bot.title.trim(), doing].filter(Boolean).join('. ')}</p></div>
      {/* Stop: what it is doing now (a routine's run, the reply in its chat), recorded as stopped by you; it is not paused. */}
      {working && <button type="button" className="button danger" title="Stop what it is doing now" {...whileBusy(busy)} onClick={() => actions.stop(bot)}><Square aria-hidden="true" />Stop</button>}
      {/* A team that is paused is resumed as a whole here; else the bot's own switch. Pause stops what it is doing and holds everything, its chat too. */}
      {team.paused ? <button type="button" className="button secondary" title="Let the whole team work again" {...whileBusy(busy)} onClick={() => actions.pauseTeam(team, false)}><Play aria-hidden="true" />Resume the team</button>
        : <button type="button" className="button secondary" title={bot.paused ? 'Let it work again' : 'Stops what it is doing. It does nothing until you resume it'} {...whileBusy(busy)} onClick={() => actions.pause(bot)}>{bot.paused ? <><Play aria-hidden="true" />Resume</> : <><Pause aria-hidden="true" />Pause</>}</button>}
      <button type="button" className="quiet-button bot-narrow" data-bot-details aria-expanded={panelOpen} onClick={actions.togglePanel}>Details</button></header>
    <BotTalk bot={bot} chat={chat} tile={Boolean(tiles?.has(bot.chatSessionId))} unread={unread?.[bot.id] ?? 0} intro={intro} covered={panelOpen} {...(chatHeld ? { held: chatHeld } : {})} />
  </section>;
}
/** The overview of the bots that are in no project, in the page's middle: what they are, their numbers, and, where the details are not beside the page, the three lists. A project's team has its Team room there (TeamRoom.tsx). */
function TeamMain({ team, data, learned, busy, local, actions, how }: BotTeamsViewProps) {
  const count = team.bots.length; const needs = teamNeeds(team); const routines = team.bots.reduce((sum, bot) => sum + bot.routines.filter((routine) => !routine.paused).length, 0);
  return <section className="bot-main" aria-label="Team overview">
    <header className="bot-main-head"><TeamMark size="large" /><div className="bot-main-title"><h2 tabIndex={-1} data-bot-fallback>Team overview</h2><p>{data.pausedAll ? 'Every bot is paused' : team.paused ? 'The team is paused' : teamWords(team)}</p></div>
      {team.paused && <button type="button" className="button secondary" title="Let the whole team work again" {...whileBusy(busy)} onClick={() => actions.pauseTeam(team, false)}><Play aria-hidden="true" />Resume the team</button>}</header>
    <div className="bot-main-scroll"><div className="bot-col">
      {team.paused && !data.pausedAll && <p className="ui-banner warning" role="status">{teamPausedWords(team)}</p>}
      <div className="bot-intro-top"><TeamMark size="large" /><div><h3>{count ? team.name : `No bots in ${team.name} yet`}</h3>
        {/* No bots: what to do first. (A project's team says this in its Team room now.) */}
        {!count ? <><p>Its bots will work in {team.directory}. Start with the bot whose job you need first, or with a team lead.</p><p><button type="button" className="button primary" onClick={() => actions.addBot(team)}><Plus aria-hidden="true" />Add a bot</button></p></>
          : <p>{team.directory !== null ? `${count === 1 ? 'This bot works' : `These ${count} bots work`} in ${team.directory}.` : `${count === 1 ? 'This bot works in a folder of its own, with its own memory' : 'These bots each work in a folder of their own, with their own memory'}.`} Choose a bot to see its job, routines, memory and work.</p>}</div></div>
      <dl className="bot-facts">
        <div className="bot-fact"><dt className="bot-fact-label">Bots</dt><dd className="bot-fact-value">{countWords(count, 'bot')}</dd><dd className="bot-fact-detail">{team.working ? `${team.working} working now.` : 'None is working now.'}</dd></div>
        <div className="bot-fact"><dt className="bot-fact-label">Routines</dt><dd className="bot-fact-value">{routines ? countWords(routines, 'routine') : 'None yet'}</dd><dd className="bot-fact-detail">Jobs the bots do without being asked.</dd></div>
        <div className="bot-fact"><dt className="bot-fact-label">Needs you</dt><dd className="bot-fact-value">{needs ? countWords(needs, 'thing') : 'Nothing'}</dd>
          <dd className="bot-fact-detail">{needs ? sentence([team.pending ? `${countWords(team.pending, 'lesson')} to approve` : '', team.offers ? `${countWords(team.offers, 'skill')} to review` : '', team.problems ? `${team.problems} ${team.problems === 1 ? 'bot' : 'bots'} with something wrong` : ''].filter(Boolean).join(', ')) + '.' : 'No lesson, skill or problem is waiting for you.'}</dd></div>
      </dl>
      <div className="bot-narrow bot-team-inline"><TeamSections team={team} pausedAll={data.pausedAll} learned={learned} busy={busy} local={local} actions={actions} /></div>
      {how}
    </div></div>
  </section>;
}
/** The teams, drawn from what it is given (the store's state and the page's actions), so it is tested without a window. */
export function BotTeamsView(props: BotTeamsViewProps) {
  const { teams, team, bot, data, learned, runs, tab, panelOpen, busy, started, local, jobDraft, agentName, actions, rootRef, onKeyDown } = props;
  // The details lie over the page only for a bot: a team's lists are in the page itself where there is no room beside it.
  return <div ref={rootRef} className={`bot-teams${panelOpen && bot ? ' panel-open' : ''}`} onKeyDown={onKeyDown}>
    <TeamRail teams={teams} team={team} actions={actions} covered={panelOpen && Boolean(bot)} chats={props.chats} unread={props.unread} roomUnread={props.roomUnread} />
    <TeamRoster team={team} bot={bot} data={data} actions={actions} covered={panelOpen && Boolean(bot)} chats={props.chats} unread={props.unread} roomUnread={props.roomUnread} />
    {/* The middle: a bot's conversation, a project's Team room, or the overview of the bots in no project. The team's lists are in the room's own scroll where the details are not beside the page. */}
    {bot ? <BotMain {...props} bot={bot} /> : team.key === OWN_TEAM ? <TeamMain {...props} />
      : <TeamRoom key={team.key} team={team} pausedAll={data.pausedAll} busy={busy} onAddBot={() => actions.addBot(team)} onResumeTeam={() => actions.pauseTeam(team, false)} onMakeLead={(view) => actions.makeLead(view)}
        lead={<>{copyNotes(team.bots).map((note) => <p key={note} className="ui-hint">{note}</p>)}<div className="bot-narrow bot-team-inline"><TeamSections team={team} pausedAll={data.pausedAll} learned={learned} busy={busy} local={local} actions={actions} /></div>{props.how}</>} />}
    <button type="button" className="bot-scrim" aria-label="Close details" tabIndex={-1} onClick={actions.closePanel} />
    {bot ? <BotDesk bot={bot} team={team} data={data} learned={learned[bot.id]} runs={runs[bot.id]} tab={tab} busy={busy} started={started} local={local} jobDraft={jobDraft} agentName={agentName} actions={actions} />
      : <TeamDesk team={team} pausedAll={data.pausedAll} learned={learned} busy={busy} local={local} actions={actions} />}
  </div>;
}

/** The roster's own keys: Alt with the up or down arrow goes to the bot before or after (the overview first), round the end. */
export function memberAfter(order: readonly string[], current: string, key: string): string | null {
  if (key !== 'ArrowDown' && key !== 'ArrowUp' || !order.length) return null; const at = Math.max(0, order.indexOf(current));
  return order[(at + (key === 'ArrowDown' ? 1 : order.length - 1)) % order.length];
}

/**
 * The teams on the page: the store's state, each action as a request to the host, and the keyboard's place. A control
 * that leaves with its action (a lesson approved, a routine deleted) hands focus to the heading of what is shown, so it
 * is never left on the page's body; the details opened over a narrow page take focus, and give it back to Details.
 */
export const BotTeams = memo(function BotTeams({ sheets, agentName, how }: { sheets: BotSheets; agentName: (engine: BotEngine) => string; how?: ReactNode }) {
  const child = useBotWindow((state) => state.child);
  const state = useBotStore(); const teams = useMemo(() => botTeams(state.data.bots, state.data.teams), [state.data.bots, state.data.teams]); const { team, bot } = shownBots(teams, state);
  // Bots' chats (docs/bots.md, section 22): the host's list, their unread replies, and which are still channels in the workspace.
  const chats = useBotChats((current) => current.chats); const unread = useBotChats((current) => current.unread); const roomUnread = useBotRooms((current) => current.unread);
  const sessionIds = useWorkspaceStore((current) => current.sessions.map((session) => session.id).join('\n')); const tiles = useMemo(() => new Set(sessionIds ? sessionIds.split('\n') : []), [sessionIds]);
  const root = useRef<HTMLDivElement>(null); const local = useMemo(() => localZone(), []);
  const shown = (selector: string) => [...(root.current?.querySelectorAll<HTMLElement>(selector) ?? [])].find((node) => node.offsetParent !== null) ?? null;
  /** Whether the page is too narrow for the details beside it, as its stylesheet decides (`--bot-desk`, set by the container query that hides them). */
  const over = () => Boolean(root.current && getComputedStyle(root.current).getPropertyValue('--bot-desk').trim() === 'over');
  const heading = () => shown('.bot-desk [data-bot-fallback]') ?? shown('[data-bot-fallback]');
  const settle = () => { setTimeout(() => { if (focusLost(botsWindow().document.activeElement, botsWindow().document.body)) heading()?.focus({ preventScroll: true }); }, 0); };
  const closePanel = (refocus = true) => { if (!useBotStore.getState().panelOpen) return; useBotStore.setState({ panelOpen: false }); if (refocus) focusSoon(() => shown('[data-bot-details]')); };
  // The team shown is kept by its key from the first draw (and when the chosen one is gone), so a new team that sorts before it does not take its place unasked.
  useEffect(() => { if (team && state.team !== team.key) useBotStore.setState({ team: team.key }); }, [team?.key, state.team]);
  // What the page shows beyond the list (the bot's lessons and runs, a team's waiting lessons) is read as it is chosen.
  useEffect(() => { void loadShown(); }, [team?.key, bot?.id]);
  // The word after Run now leaves by itself.
  useEffect(() => { if (!state.started) return; const timer = setTimeout(() => useBotStore.setState({ started: null }), 8000); return () => clearTimeout(timer); }, [state.started]);
  // Details over the page are a bot's: they close when it is gone, and when the page grows wide enough to hold them beside it.
  useEffect(() => { if (state.panelOpen && !bot) useBotStore.setState({ panelOpen: false }); }, [state.panelOpen, bot?.id]);
  useEffect(() => {
    const node = root.current; if (!node || typeof ResizeObserver === 'undefined') return;
    // Grown wide enough for the details beside it: they are no longer over the page, and focus that was on their Close (which leaves) goes to their heading.
    const observer = new ResizeObserver(() => { if (useBotStore.getState().panelOpen && !over()) { useBotStore.setState({ panelOpen: false }); settle(); } });
    observer.observe(node); return () => observer.disconnect();
  }, [Boolean(team)]);
  // Escape closes the details laid over the page, wherever focus is; a question or sheet that takes the key first keeps it.
  useEffect(() => {
    if (!state.panelOpen) return; const key = (event: globalThis.KeyboardEvent) => { if (event.key !== 'Escape' || event.defaultPrevented || botsWindow().document.querySelector('dialog[open]')) return; event.preventDefault(); closePanel(); };
    const host = child ?? window; host.addEventListener('keydown', key); return () => host.removeEventListener('keydown', key);
  }, [state.panelOpen, child]);
  if (!team) return null;
  const said = (value: (BotData & Partial<BotSaved>) | null) => { if (value?.warning) useBotStore.setState({ error: value.warning }); return value; };
  const draft = (id: string, text?: string) => useBotStore.setState((current) => { const { [id]: _gone, ...rest } = current.jobDrafts; return { jobDrafts: text === undefined ? rest : { ...rest, [id]: text } }; });
  const actions: BotActions = {
    pause: (view) => void botAct({ action: 'bot-pause', id: view.id, paused: !view.paused }),
    // Stop (docs/bots.md, section 22): its run and its chat's reply stop, recorded "Stopped by you."; it is not paused.
    stop: (view) => void botAct({ action: 'bot-stop', id: view.id }).then((value) => { if (value) showNotice(`${view.name} stopped.`); }),
    // A chat run's message, where it is in the conversation (or its channel, while its chat is one).
    showInChat: (view, run) => {
      if (useWorkspaceStore.getState().sessions.some((session) => session.id === view.chatSessionId)) { jumpToChannel(view.chatSessionId); return; }
      const id = runMessage(view, run, useBotStore.getState().runs[view.id]); closePanel(false);
      if (!id) { showNotice('That run’s message is not in this conversation: it came before it, or a new conversation was started since.'); return; }
      // Only its conversation scrolls: scrollIntoView would move the page under it too.
      setTimeout(() => { const shown = botsWindow().document.querySelector<HTMLElement>(`.bot-talk [data-chat-item="${id}"]`); const thread = shown?.closest<HTMLElement>('.chat-thread'); if (!shown || !thread) return;
        thread.scrollTop += shown.getBoundingClientRect().top - thread.getBoundingClientRect().top - Math.max(0, (thread.clientHeight - shown.offsetHeight) / 2);
        shown.classList.add('bot-found'); setTimeout(() => shown.classList.remove('bot-found'), 2000); }, 0);
    },
    openChat: sheets.openChat, settings: sheets.settings, editRoutine: sheets.editRoutine, newRoutine: sheets.newRoutine, history: sheets.history,
    runNow: (view, routine, docker) => void botRunNow(view.id, routine.id, false, docker),
    // The routine's own Paused, saved as its editor saves it: nothing else of the routine changes.
    toggleRoutine: (view, routine) => void botAct(routineSave(view.id, { ...routineForm(routine, view.notify?.[routine.id], view.webhooks?.[routine.id]), paused: !routine.paused }, view.engine.engine)).then(said),
    // At once, with Undo for a few seconds (the host holds it meanwhile, so it cannot fire).
    deleteRoutine: (view, routine) => void removeWithUndo({ action: 'bot-routine-remove', botId: view.id, routineId: routine.id }, `“${routine.name}” was deleted.`).then(settle),
    newSecret: (view, routine) => void botAct({ action: 'bot-routine-secret', botId: view.id, routineId: routine.id }).then((value) => { if (value?.secret) sheets.setSecret(value.secret); }),
    editJob: (view) => { draft(view.id, view.instructions); focusSoon(() => botsWindow().document.getElementById('bot-job')); },
    draftJob: (view, text) => draft(view.id, text),
    cancelJob: (view) => { draft(view.id); focusSoon(() => botsWindow().document.getElementById('bot-job-edit')); },
    // Its instructions alone, saved as its settings save them (botSave): every other setting goes back as it is.
    saveJob: (view) => { const text = useBotStore.getState().jobDrafts[view.id]; if (text === undefined) return; const done = () => { draft(view.id); focusSoon(() => botsWindow().document.getElementById('bot-job-edit')); };
      if (text === view.instructions) done(); else void botAct(botSave({ ...botForm(view), instructions: text })).then((value) => { if (said(value)) done(); }); },
    approve: (view, item) => void botLearn({ action: 'bot-learning-approve', botId: view.id, id: item.id }).then(settle),
    // A waiting lesson dismissed can be brought back for a few seconds (bot-learning-undismiss); a skill offer set aside has no Undo.
    dismiss: (view, item) => void botLearn(item.status === 'offered' ? { action: 'bot-skill-dismiss', botId: view.id, routineId: item.routineId } : { action: 'bot-learning-dismiss', botId: view.id, id: item.id }).then((value) => {
      if (value && item.status === 'pending') showNotice(`${view.name} will not keep that lesson.`, { undo: () => botLearn({ action: 'bot-learning-undismiss', botId: view.id, id: item.id }, true) }); settle(); }),
    undo: (view, item) => void botLearn({ action: 'bot-learning-undo', botId: view.id, id: item.id }).then(settle),
    review: (view, offer) => { if (offer.skill) sheets.review(view, offer.routineId, offer.routine, offer.skill); },
    pickTeam: (key) => { if (key !== team.key) selectTeam(key); },
    addTeam: sheets.addTeam, addBot: sheets.addBot, newBot: sheets.newBot, copyToTeam: sheets.copyToTeam,
    // Paused: said from the answer, which comes once the background runner said whether it stopped the team's runs (docs/bots.md, section 21.5).
    pauseTeam: (item, paused) => { if (item.directory === null) return; void botAct({ action: 'bot-team-pause', directory: item.directory, paused }).then((value) => { if (value) showNotice(paused ? teamPausedWords({ name: item.name, bots: value.bots.filter((view) => botTeamKey(view) === item.key) }, true) : `The ${item.name} team is back at work.`); settle(); }); },
    removeTeam: sheets.removeTeam, inboxTeam: sheets.inboxTeam,
    reviewFiles: (view, enabled, checks) => { const directory = teamFolder(view); if (directory !== null) void botAct({ action: 'bot-team-files', directory, botId: view.id, enabled, checks }).then(said); },
    setLead: (view, leads) => { const directory = teamFolder(view); if (directory !== null) void botAct({ action: 'bot-team-lead', directory, botId: leads ? view.id : null }).then(said); },
    // From the Team room, when a message found no lead: whether it was done, so the room can say the message may be sent again.
    makeLead: async (view) => { const directory = teamFolder(view); return directory !== null && Boolean(said(await botAct({ action: 'bot-team-lead', directory, botId: view.id }))); },
    // The page goes to the team's overview as the bot leaves, and back to the bot when it is undone.
    removeBot: (view, next) => void removeWithUndo({ action: 'bot-remove', id: view.id, ...(next !== undefined ? { lead: next } : {}) }, `${view.name} was removed.`, [view.chatSessionId], () => selectBot(view)).then((value) => { if (value) closePanel(false); settle(); }),
    go: (member, tab) => {
      selectMember(member, tab);
      // From a team's list to a bot's part: its details open (over the page where they are not beside it) and take focus.
      if (tab) { if (over()) useBotStore.setState({ panelOpen: true }); focusSoon(heading); }
      else closePanel(false);
    },
    pickTab: (tab, focus) => { useBotStore.setState({ tab }); if (focus) focusSoon(() => botsWindow().document.getElementById(`bot-tab-${tab}`)); },
    openTab: (tab) => {
      useBotStore.setState(over() ? { tab, panelOpen: true } : { tab });
      focusSoon(() => { const button = shown(`#bot-tab-${tab}`); if (button) return button; botsWindow().document.getElementById(`bot-panel-${tab}`)?.scrollIntoView({ block: 'nearest' }); return shown('.bot-desk [data-bot-fallback]'); });
    },
    togglePanel: () => { if (useBotStore.getState().panelOpen) closePanel(); else { useBotStore.setState({ panelOpen: true }); focusSoon(() => shown('.bot-desk [data-bot-fallback]')); } },
    closePanel: () => closePanel(),
  };
  const keys = (event: KeyboardEvent) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || inField(event.target as HTMLElement | null)) return; const next = memberAfter([TEAM_OVERVIEW, ...team.bots.map((item) => item.id)], bot?.id ?? TEAM_OVERVIEW, event.key); if (!next) return;
    event.preventDefault(); actions.go(next); focusSoon(() => shown(`[data-member="${next}"]`));
  };
  return <BotTeamsView teams={teams} team={team} bot={bot} data={state.data} learned={state.learned} runs={state.runs} tab={state.tab} panelOpen={state.panelOpen} busy={state.busy} started={state.started} local={local}
    jobDraft={bot ? state.jobDrafts[bot.id] : undefined} agentName={agentName} actions={actions} how={how} rootRef={root} onKeyDown={keys} chats={chats} unread={unread} roomUnread={roomUnread} tiles={tiles} />;
});
