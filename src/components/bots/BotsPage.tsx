import { useEffect, useMemo, useState } from 'react';
import { popOutBots, useBotWindow, botsWindow } from '../../state/bot-window';
import { ExternalLink, PanelTopClose, Bot as BotIcon, MessagesSquare, Pause, Play, Plus, Users } from 'lucide-react';
import { BOT_CHAT_LIMIT } from '../../../shared/bot-chat';
import { BOT_HOOK_PORT, routineTargets, type BotCost, type BotData, type BotEngine, type BotRun, type BotSaved, type BotSkill, type BotView, type Routine } from '../../../shared/bots';
import type { BotLearningRequest, LearnedItem } from '../../../shared/bot-learning';
import type { DiscordView } from '../../../shared/bot-discord';
import { workbench } from '../../runtime/workbench';
import { useWorkspaceStore } from '../../state/workspace-store';
import { jumpToChannel } from '../shell/StatusBar';
import { useAgentStore } from '../../state/agent-store';
import { botTeamKey, botTeams, OWN_TEAM, teamKey, type BotTeam } from '../../../shared/bot-teams';
import { sameFolder } from '../../../shared/channel-name';
import { botAct, botAsk, botCost, botLearn, botRunNow, loadBotLearned, loadBotRuns, refreshBots, selectBot, selectTeam, setBotData, shownBots, teamCopies, useBotStore, watchBots } from '../../state/bot-store';
import { useEngineUse } from '../../state/engine-use';
import { showNotice } from '../../state/page-notice';
import { openSettings } from '../../state/settings-section';
import { BOT_KEY_OVERLAYS, botForm, BotEditor, botSave, BotSheet, ENGINE_NAMES, learnedSkillChange, LearnedList, NEW_BOT, NEW_ROUTINE, newBotKey, pausedNote, reveal, RoutineEditor, routineForm, routineSave, RunsList, SkillOfferEditor, useLostBotWarning } from '../BotsPanel';
import { useProjectCards } from '../ProjectsPanel';
import { ConfirmStep } from '../ConfirmStep';
import { AddBotDialog, AddTeamDialog, CopyToTeamDialog, RemoveTeamDialog, TeamInboxDialog, type TeamProject } from './BotDialogs';
import { removeWithUndo } from '../../runtime/bot-remove';
import { BotWizard } from '../BotWizard';
import { DISCORD_STATE } from '../DiscordSetup';
import { ForDevelopers, HowThisWorks } from '../HowThisWorks';
import { focusSoon } from '../focus-return';
import { BotTeams, type BotSheets } from './BotTeams';

type BotForm = ReturnType<typeof botForm>; type RoutineForm = ReturnType<typeof routineForm>;
/**
 * What the page draws under its heading: the teams; while the first read is under way, that it is reading; with no bots,
 * the card that offers New bot; and when the first read failed, that card too (with the reason above it and Read again),
 * so New bot is never out of reach.
 */
export const pageShows = (loaded: boolean, failed: boolean, bots: number, teams = 0): 'teams' | 'none' | 'unread' | 'wait' => loaded ? bots || teams ? 'teams' : 'none' : failed ? 'unread' : 'wait';
/** What cannot be read, what that means meanwhile, and what starting again loses (docs/bots.md, section 21.1). */
export const RECORDS_WORDS = {
  teams: { problem: 'Trace could not read its teams’ records (bot-teams.json in its storage folder). Until this is put right, teams are shown without their pauses, leads and roles, a team with no bots is not shown, and scheduled routines of bots in projects are not run, because Trace cannot tell which teams are paused. The bots themselves are as they were.',
    question: 'Start again with empty team records? Every team’s pause, its lead and each bot’s role are lost: no team is paused, and scheduled routines continue from now. The bots are not touched, and the file as it is now is kept in Trace’s storage folder (config-backups).' },
  removed: { problem: 'Trace could not read its list of what was just removed (bot-removed.json in its storage folder). Until this is put right, no bot, team or routine can be removed with Undo.',
    question: 'Start again with an empty list? Whatever was removed in the last seconds and could still be brought back stays removed. The file as it is now is kept in Trace’s storage folder (config-backups).' },
} as const;
/** A record file that cannot be read: what it means, and the one way to put it right from here, which asks first. */
export function RecordsRepair({ file, busy, asking, onAsk, onKeep, onReset }: { file: keyof typeof RECORDS_WORDS; busy: boolean; asking: boolean; onAsk(): void; onKeep(): void; onReset(): void }) {
  return <div className="ui-banner warning bot-repair" role="status"><div><p>{RECORDS_WORDS[file].problem}</p>
    {asking ? <ConfirmStep question={RECORDS_WORDS[file].question} action="Start again" busy={busy} onCancel={onKeep} onConfirm={onReset} />
      : <p><button type="button" className="button secondary small" onClick={onAsk}>Start again with empty records</button></p>}</div></div>;
}
/** The projects Add a team offers: those Trace knows (the Projects page's own list, on this computer) that have no team yet, by name. The host checks the one chosen again. */
/** `copies`: the projects the host said are copies of another, whose team their bots are in (`bot-team-copies`). */
export function teamlessProjects(cards: readonly { directory: string | null; name: string }[], teams: readonly Pick<BotTeam, 'directory'>[], copies: readonly string[] = []): TeamProject[] {
  const seen: TeamProject[] = []; const works = (directory: string) => teams.some((team) => team.directory !== null && sameFolder(team.directory, directory)) || copies.some((copy) => sameFolder(copy, directory));
  for (const card of cards) if (card.directory && !works(card.directory) && !seen.some((item) => sameFolder(item.directory, card.directory!))) seen.push({ directory: card.directory, name: card.name });
  return seen.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}
/** The team a saved bot is in now, when its save moved it (its folder was changed in All settings): the page follows it there. None when it stayed. */
export const movedTeam = (before: Pick<BotView, 'folder' | 'teamDirectory'> | undefined, after: Pick<BotView, 'folder' | 'teamDirectory'> | undefined) => before && after && botTeamKey(before) !== botTeamKey(after) ? botTeamKey(after) : null;

/** After a run ends, its agent's last lines are still being read, for 2 seconds (LAST_LINES_MS, bots/service.ts): its runs are read once more when they are in. */
const LINES_IN_MS = 3_000;
/** What the bot whose Runs sheet is open cost, read each time its runs are; kept with whose it is, so another bot's is never shown. Undefined while not known. */
export function useBotCost(botId: string | null, runs: BotRun[] | undefined): BotCost | undefined {
  const [read, setRead] = useState<{ bot: string; cost?: BotCost } | null>(null);
  useEffect(() => {
    if (!botId || !runs) return; let live = true; void botCost(botId).then((cost) => { if (live) setRead({ bot: botId, cost }); });
    const now = Date.now(); const fresh = runs.some((run) => run.endedAt && Math.abs(now - Date.parse(run.endedAt)) < LINES_IN_MS); const timer = fresh ? setTimeout(() => void loadBotRuns(botId), LINES_IN_MS) : undefined;
    return () => { live = false; clearTimeout(timer); };
  }, [botId, runs]);
  return read && read.bot === botId ? read.cost : undefined;
}
/**
 * Bots (docs/bots.md, sections 6 and 20): a team for each project, drawn from the bots themselves (BotTeams.tsx), with
 * the bots in the window's store (state/bot-store.ts). The host keeps the bots, the clock and the runs
 * (electron/services/bots/); a routine's message opens the bot's chat (src/runtime/bot-run.ts). A bot's settings, a
 * routine, its runs, New bot and a skill offered open in a side sheet (BotSheet), as they did on the page of cards.
 */
export function BotsPage() {
  const child = useBotWindow((state) => state.child);
  const detach = () => {
    const store = useWorkspaceStore.getState();
    if (popOutBots(() => store.setView('bots'))) store.setView('workspace');
    else useBotStore.setState({ error: 'Trace could not open the Bots window. Try again.' });
  };
  const agents = useAgentStore((state) => state.agents);
  const data = useBotStore((state) => state.data); const loaded = useBotStore((state) => state.loaded); const busy = useBotStore((state) => state.busy); const error = useBotStore((state) => state.error);
  const learned = useBotStore((state) => state.learned); const allRuns = useBotStore((state) => state.runs);
  const setError = (text: string) => useBotStore.setState({ error: text });
  const [bot, setBot] = useState<BotForm | null>(null); const [routine, setRoutine] = useState<{ botId: string; form: RoutineForm; engine: BotEngine['engine'] } | null>(null);
  /** New bot opens the wizard (BotWizard.tsx): a template, or Start from scratch, which opens the editor. */
  const [wizard, setWizard] = useState(false); const [wizardBusy, setWizardBusy] = useState(false);
  // A wizard's warning that came after it was gone (useLostBotWarning) is said here, once.
  const lost = useLostBotWarning((state) => state.text); useEffect(() => { if (lost) { setError(lost); useLostBotWarning.setState({ text: null }); } }, [lost]);
  const [secret, setSecret] = useState<BotSaved['secret'] | null>(null); const [sendSecret, setSendSecret] = useState<BotSaved['sendSecret'] | null>(null);
  /** The bot whose runs are open in the sheet, and Delete bot's question in the settings sheet. */
  const [runsOf, setRunsOf] = useState<string | null>(null); const [removing, setRemoving] = useState(false);
  const cost = useBotCost(runsOf, runsOf ? allRuns[runsOf] : undefined);
  /** The dialogs of section 21: Add a bot (to the team with that key), Add a team, Copy to a team (the bot with that id). */
  const [dialog, setDialog] = useState<{ kind: 'bot' | 'remove' | 'inbox'; team: string } | { kind: 'team'; copies: string[] } | { kind: 'copy'; bot: string } | null>(null);
  /** Which unreadable record file the person is being asked about, before it is started again. */
  const [repairing, setRepairing] = useState<'teams' | 'removed' | null>(null);
  const use = useEngineUse(); const cards = useProjectCards(); const teams = useMemo(() => botTeams(data.bots, data.teams), [data.bots, data.teams]);
  /** A skill being reviewed before it is saved (docs/bots.md, section 12). */
  const [offer, setOffer] = useState<{ botId: string; name: string; routineId: string; routine: string; skill: BotSkill } | null>(null);
  useEffect(() => watchBots(), []);
  /** The bots as an answer gave them; one that was not there before (New bot) is shown, in its team. */
  const taken = (value: BotData) => { const had = new Set(useBotStore.getState().data.bots.map((item) => item.id)); const known = useBotStore.getState().loaded; setBotData(value); const made = known && value.bots.find((item) => !had.has(item.id)); if (made) selectBot(made); };
  /** A web address's test and new secret (docs/bots.md, section 17): the bot's own address, or a routine's. */
  const hookTest = (botId: string, routineId?: string) => workbench<BotData & Partial<BotSaved>>({ action: 'bot-webhook-test', botId, ...(routineId ? { routineId } : {}) }).then((value) => { setBotData(value); return value.test ?? null; }).catch((e: Error) => ({ ok: false, text: e.message }));
  const hookSecret = (botId: string, routineId?: string) => void botAct({ action: 'bot-webhook-secret', botId, ...(routineId ? { routineId } : {}) }).then((value) => { if (value?.sendSecret) setSendSecret(value.sendSecret); });
  /** Send a test to a bot's Discord channel (docs/bots.md, section 18). */
  const discordTest = (botId: string) => workbench<DiscordView & { test?: { ok: boolean; text: string } }>({ action: 'discord-test', botId }).then((value) => value.test ?? null).catch((e: Error) => ({ ok: false, text: e.message }));
  /** A choice under What it learned, in the settings sheet or a skill's review: the page's Memory shows the same list (the store's). */
  const learn = async (request: BotLearningRequest, kind?: LearnedItem['kind']) => {
    const fresh = await botLearn(request); if (!fresh) return false;
    // A learned skill changes the bot's skills: an open settings form takes them, so saving it does not put the old ones back.
    // Only then: any other choice here (Approve, Dismiss, the switch) leaves the skills being written in the form alone.
    // From the bots this choice's own read answered with: the store may hold an older list when reads answer out of turn.
    const saved = fresh.bots.find((item) => item.id === request.botId);
    if (saved && learnedSkillChange(request.action, kind)) setBot((form) => form?.id === saved.id ? { ...form, skills: saved.skills } : form); return true;
  };
  const chatAgents = agents.filter((agent) => agent.active && agent.definition?.acp).map((agent) => ({ id: agent.id, name: agent.look.name }));
  /** A name the host refused (another bot of the team has it) is said under the name in the settings sheet, as Add a bot says it; it goes as the name is changed. */
  const [nameError, setNameError] = useState<{ name: string; text: string } | null>(null);
  const saveBot = () => { if (!bot) return; setNameError(null); let saved: (BotData & Partial<BotSaved>) | null = null;
    // What follows a save runs once the store is no longer busy, as it did when Save went through botAct: the sheet closes then, and focus goes where it is sent.
    const done = (value: BotData & Partial<BotSaved>) => { setBot(null); if (value.sendSecret) setSendSecret(value.sendSecret); if (value.warning) setError(value.warning); if (!bot.id) { const made = value.bots.find((item) => !data.bots.some((had) => had.id === item.id)); if (made) selectBot(made); return; }
    // The bot shown, saved into another folder, is in another team now: the page goes there with it, and its heading takes focus (the button that opened its settings may be gone).
    const after = value.bots.find((item) => item.id === bot.id);
    if (after && useBotStore.getState().member === bot.id && movedTeam(data.bots.find((item) => item.id === bot.id), after)) { selectBot(after); focusSoon(() => botsWindow().document.querySelector<HTMLElement>('.bot-main [data-bot-fallback]')); } };
    void botAsk(botSave(bot), (value) => { saved = value; }).then((refused) => { if (!refused) { if (saved) done(saved); return; } if (refused.code === 'BOT_NAME_TAKEN') { setNameError({ name: bot.name, text: refused.message }); focusSoon(() => botsWindow().document.querySelector<HTMLElement>('.bot-sheet [aria-label="Bot name"]')); } else setError(refused.message); }); };
  /** Saves the routine, then (Save and run now) runs it once: a new routine is the bot's last after the save. */
  const saveRoutine = async (run = false) => {
    if (!routine) return; const { botId, form } = routine; const value = await botAct(routineSave(botId, form, routine.engine)); if (!value) return;
    setRoutine(null); if (value.secret) setSecret(value.secret); if (value.sendSecret) setSendSecret(value.sendSecret); if (value.warning) setError(value.warning);
    const id = form.id ?? value.bots.find((item) => item.id === botId)?.routines.at(-1)?.id; if (run && id) await botRunNow(botId, id, true);
  };
  const newBot = () => { setError(''); setDialog(null); setWizard(true); };
  /** Add a bot's and Copy to a team's answer: the bot that was not there before is shown, in its team, and the page says it joined. */
  const joined = (team: string) => (value: BotData & Partial<BotSaved>) => { const had = new Set(data.bots.map((item) => item.id)); const made = value.bots.find((item) => !had.has(item.id)); setDialog(null); if (made) { selectBot(made, 'about'); showNotice(`${made.name} joined the ${team} team.`); } if (value.warning) setError(value.warning); };
  /** Add a team's answer: the team that was not there before is shown. */
  const founded = (value: BotData & Partial<BotSaved>) => { const had = new Set((data.teams ?? []).map((item) => item.id)); const made = (value.teams ?? []).find((item) => !had.has(item.id)); setDialog(null); if (made) { selectTeam(teamKey(made.directory)); showNotice(`${botTeams(value.bots, value.teams).find((item) => item.directory !== null && sameFolder(item.directory, made.directory))?.name ?? 'The project'} has a team.`); } if (value.warning) setError(value.warning); };
  // The sheets the teams open, the same functions on every draw: the teams are drawn again only when what they show changes, not with each key typed in a sheet's form.
  const sheets = useMemo<BotSheets>(() => ({
    addTeam: () => { setError(''); void teamCopies(cards.flatMap((card) => card.directory ? [card.directory] : [])).then((copies) => setDialog({ kind: 'team', copies })); }, addBot: (team) => { setError(''); setDialog({ kind: 'bot', team: team.key }); }, removeTeam: (team) => { setError(''); setDialog({ kind: 'remove', team: team.key }); }, inboxTeam: (team) => { setError(''); setDialog({ kind: 'inbox', team: team.key }); }, copyToTeam: (view) => { setError(''); setDialog({ kind: 'copy', bot: view.id }); }, newBot: () => { setError(''); setDialog(null); setWizard(true); },
    // A bot's chat is on this page (docs/bots.md, section 22), unless it is still a channel in the workspace, which opens.
    openChat: (view) => { setError(''); if (useWorkspaceStore.getState().sessions.some((session) => session.id === view.chatSessionId)) { jumpToChannel(view.chatSessionId); return; } setRunsOf(null); selectBot(view); focusSoon(() => botsWindow().document.querySelector<HTMLElement>('.bot-main [data-bot-fallback]')); },
    history: (view) => { setError(''); void loadBotRuns(view.id).then((list) => { if (list) setRunsOf(view.id); }); },
    settings: (view) => { setError(''); setRemoving(false); setBot(botForm(view)); void loadBotLearned(view.id); },
    editRoutine: (view: BotView, item: Routine) => { setError(''); setRoutine({ botId: view.id, form: routineForm(item, view.notify?.[item.id], view.webhooks?.[item.id]), engine: view.engine.engine }); },
    newRoutine: (view) => { setError(''); setRoutine({ botId: view.id, form: { ...NEW_ROUTINE(), target: routineTargets(view.engine.engine)[0] }, engine: view.engine.engine }); },
    review: (view, routineId, routineName, skill) => setOffer({ botId: view.id, name: view.name, routineId, routine: routineName, skill }),
    setSecret,
  }), []);
  const agentName = useMemo(() => (engine: BotEngine) => engine.engine === 'custom' ? agents.find((agent) => agent.id === engine.agent)?.look.name ?? 'Custom agent' : ENGINE_NAMES[engine.engine], [agents]);
  // N adds a bot (newBotKey), the page's one action by key as well (the 1.72 audit): to the project team shown, Add a bot; with no project team shown, the wizard.
  useEffect(() => { const key = (event: KeyboardEvent) => { if (!newBotKey(event, event.target as HTMLElement | null, Boolean(botsWindow().document.querySelector(BOT_KEY_OVERLAYS)))) return; event.preventDefault(); setError('');
    const state = useBotStore.getState(); const shown = shownBots(botTeams(state.data.bots, state.data.teams), state).team; if (shown && shown.key !== OWN_TEAM) setDialog({ kind: 'bot', team: shown.key }); else setWizard(true); }; const host = child ?? window; host.addEventListener('keydown', key); return () => host.removeEventListener('keydown', key); }, [child]);
  const how = useMemo(() => <HowThisWorks><ul className="bot-how">
    <li>A team is every bot that works in one project folder. Bots with a folder of their own are under Not in a project.</li>
    <li>Each bot has one chat that stays, here on its page. Trace starts it when a message is for it, from you, a routine or Discord, and stops it after a few minutes with nothing to do; its conversation stays, and goes on next time. Up to {BOT_CHAT_LIMIT} bots’ chats run at once, beside your channels.</li>
    <li>Routines never write into the chat while you are typing in it, and run with no more permission than the bot’s routine level, Ask unless you change it.</li>
    <li>Pause stops what a bot is doing and holds everything from it, its chat too, until you resume it. Pausing a team pauses every bot in it. Pause all holds every routine, and lets what is running finish.</li>
    <li>{data.runnerRoutines ? 'While Trace is closed, the background runner keeps scheduled routines of Claude Code and Codex bots going on their own.' : 'Turn on Keep channels running after Trace quits (Settings) to keep scheduled routines going while Trace is closed.'} A scheduled time missed while Trace was closed runs once when Trace opens, however late; several missed times run once. Times that pass while a routine or bot is paused are not made up.</li>
  </ul></HowThisWorks>, [data.runnerRoutines]);
  const runsBot = runsOf ? data.bots.find((item) => item.id === runsOf) : undefined;
  // A sheet that is really open: a bot deleted elsewhere while its runs were open closes that sheet, and the page says its errors again.
  const sheet = Boolean(bot || routine || runsBot || wizard || offer); const shows = pageShows(loaded, Boolean(error), data.bots.length, data.teams?.length ?? 0);
  const dialogTeam = dialog?.kind === 'bot' ? teams.find((item) => item.key === dialog.team) : undefined; const leaving = dialog?.kind === 'remove' ? teams.find((item) => item.key === dialog.team) : undefined; const inboxOf = dialog?.kind === 'inbox' ? teams.find((item) => item.key === dialog.team) : undefined;
  /** Remove this team, once the question is answered: the team and its bots go at once, with Undo for a few seconds; the page shows what is left, its heading taking focus. */
  const removeTeam = (team: BotTeam<BotView>) => { setDialog(null); if (team.directory === null) return; const count = team.bots.length;
    void removeWithUndo({ action: 'bot-team-remove', directory: team.directory }, `The ${team.name} team was removed${count ? `, with its ${count} ${count === 1 ? 'bot' : 'bots'}` : ''}.`, team.bots.map((member) => member.chatSessionId), () => selectTeam(team.key)).then(() => focusSoon(() => botsWindow().document.querySelector<HTMLElement>('.bot-main [data-bot-fallback]'))); }; const dialogBot = dialog?.kind === 'copy' ? data.bots.find((item) => item.id === dialog.bot) : undefined; const routineBot = routine ? data.bots.find((item) => item.id === routine.botId) : undefined;
  const shownLearned = bot?.id ? learned[bot.id] : undefined;

  return <section className="bots-panel">
    <div className="bot-page-top"><header className="ui-page-head"><span className="ui-page-icon" aria-hidden="true"><BotIcon /></span><div><h1>Bots</h1><p>A team for each project. This page shows every team, whichever project your channels have open.</p></div>
      <div className="ui-page-actions">
        {child ? <button className="button secondary" type="button" onClick={() => child.close()}><PanelTopClose aria-hidden="true" />Dock in Trace</button>
          : <button className="button secondary" type="button" onClick={detach} title="Keep Bots open beside the workspace"><ExternalLink aria-hidden="true" />Pop out Bots</button>}
        {/* Discord (docs/bots.md, section 18): connect it from here; once connected, where it stands opens Settings → Discord. */}
        {data.discord && (data.discord.state === 'off' ? <button type="button" className="button secondary" onClick={() => openSettings('discord')}><MessagesSquare aria-hidden="true" />Connect Discord</button>
          : <button type="button" className="quiet-button" onClick={() => openSettings('discord')}><MessagesSquare aria-hidden="true" />Discord: {data.discord.state === 'connected' && data.discord.server ? data.discord.server : DISCORD_STATE[data.discord.state][0]}</button>)}
        <button type="button" className="button secondary" aria-disabled={busy || undefined} onClick={() => void botAct({ action: 'bot-pause-all', paused: !data.pausedAll })}>{data.pausedAll ? <><Play aria-hidden="true" />Resume all</> : <><Pause aria-hidden="true" />Pause all</>}</button>
        {/* Add a bot is at the foot of each team's roster, and Add a team at the foot of the rail (section 21): New bot left this heading. */}
      </div></header></div>
    {(data.pausedAll || data.teamsUnread || data.removedUnread || (error && !sheet) || secret || sendSecret) && <div className="bot-page-notes">
      {data.pausedAll && <p className="ui-banner warning" role="status">Every bot is paused. Nothing runs, Run now included, until you press Resume all.</p>}
      {data.teamsUnread && <RecordsRepair file="teams" busy={busy} asking={repairing === 'teams'} onAsk={() => setRepairing('teams')} onKeep={() => setRepairing(null)} onReset={() => { setRepairing(null); void botAct({ action: 'bot-records-reset', file: 'teams' }); }} />}
      {data.removedUnread && <RecordsRepair file="removed" busy={busy} asking={repairing === 'removed'} onAsk={() => setRepairing('removed')} onKeep={() => setRepairing(null)} onReset={() => { setRepairing(null); void botAct({ action: 'bot-records-reset', file: 'removed' }); }} />}
      {error && !sheet && <p key={error} className="error-message" role="alert" ref={reveal}>{error}</p>}
      {secret && <div key={secret.secret} className="ui-card bot-secret" role="status" ref={reveal}><h2>The webhook’s secret</h2><p>Shown once. Copy it now: Trace keeps it, but never shows it again (make a new one to change it).</p>
        <code className="bot-secret-value">{secret.secret}</code>
        <ForDevelopers><p className="ui-hint">POST to <code>{data.webhook?.url ?? `http://127.0.0.1:${BOT_HOOK_PORT}`}{secret.path}</code> from this computer, or, with Phone access on, the same path at this computer’s Tailscale address. Sign with <code>X-Trace-Timestamp</code> (Unix seconds) and <code>X-Trace-Signature: sha256=</code>HMAC-SHA256 of <code>timestamp.body</code>.</p></ForDevelopers>
        <div className="ui-actions"><button type="button" className="button secondary small" onClick={() => void navigator.clipboard?.writeText(secret.secret)}>Copy secret</button><button type="button" className="quiet-button small" onClick={() => setSecret(null)}>I have copied it</button></div></div>}
      {sendSecret && <div key={sendSecret.secret} className="ui-card bot-secret" role="status" ref={reveal}><h2>The signing secret for {sendSecret.url}</h2><p>Shown once. Copy it into the program at that address: Trace keeps it encrypted and never shows it again (make a new one to change it).</p>
        <code className="bot-secret-value">{sendSecret.secret}</code>
        <ForDevelopers><p className="ui-hint">Check each request: HMAC-SHA256 of <code>X-Trace-Timestamp</code>, a dot and the raw body, with this secret, must equal the hex after <code>sha256=</code> in <code>X-Trace-Signature</code> (compare in constant time), and the timestamp must be within 5 minutes. <code>X-Trace-Delivery</code> is the same for each try of one result.</p></ForDevelopers>
        <div className="ui-actions"><button type="button" className="button secondary small" onClick={() => void navigator.clipboard?.writeText(sendSecret.secret)}>Copy secret</button><button type="button" className="quiet-button small" onClick={() => setSendSecret(null)}>I have copied it</button></div></div>}
    </div>}
    {dialogTeam && dialogTeam.directory !== null && <AddBotDialog team={dialogTeam} teams={teams} use={use} busy={busy} agentName={agentName} onAdd={(request) => botAsk(request, joined(dialogTeam.name))} onWizard={newBot} onClose={() => setDialog(null)} />}
    {inboxOf && inboxOf.directory !== null && <TeamInboxDialog team={inboxOf} inbox={data.inboxes?.find((item) => item.team === data.teams?.find((record) => sameFolder(record.directory, inboxOf.directory!))?.id)} busy={busy} onSet={(request) => botAsk(request)} onPick={async () => (await window.codingHub?.pickDirectory()) ?? null} onClose={() => setDialog(null)} />}
    {leaving && <RemoveTeamDialog team={leaving} busy={busy} onRemove={() => removeTeam(leaving)} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'team' && <AddTeamDialog projects={teamlessProjects(cards, teams, dialog.copies)} copies={dialog.copies.length > 0} teams={teams} use={use} busy={busy} onAdd={(request) => botAsk(request, founded)} onClose={() => setDialog(null)} />}
    {dialogBot && <CopyToTeamDialog bot={dialogBot} teams={teams} busy={busy} onAdd={(request) => botAsk(request, joined(teams.find((item) => item.directory !== null && sameFolder(item.directory, request.directory))?.name ?? 'project'))} onClose={() => setDialog(null)} />}
    {wizard && <BotSheet busy={wizardBusy} onClose={() => setWizard(false)}><BotWizard bots={data.bots} pausedAll={data.pausedAll} agents={chatAgents} onData={taken} onBusy={setWizardBusy} onLost={(text) => useLostBotWarning.setState({ text })} onScratch={() => { setWizard(false); setBot(NEW_BOT()); }} onClose={() => setWizard(false)} /></BotSheet>}
    {bot && <BotSheet busy={busy} onClose={() => setBot(null)}><BotEditor form={bot} setForm={setBot} agents={chatAgents} bots={data.bots.map((item) => ({ id: item.id, name: item.name }))} busy={busy} error={error} nameError={nameError && nameError.name === bot.name ? nameError.text : ''} onSave={saveBot} onCancel={() => setBot(null)}
      onTest={() => bot.id ? hookTest(bot.id) : Promise.resolve(null)} onSecret={() => { if (bot.id) hookSecret(bot.id); }}
      discord={{ state: data.discord?.state, ...(bot.id ? { channel: data.bots.find((item) => item.id === bot.id)?.discord?.channel ?? null, note: data.bots.find((item) => item.id === bot.id)?.discord?.note ?? null } : {}), test: () => bot.id ? discordTest(bot.id) : Promise.resolve(null) }}
      remove={bot.id ? { asking: removing, ask: () => setRemoving(true), keep: () => setRemoving(false), confirm: () => { const id = bot.id!; setRemoving(false); void botAct({ action: 'bot-delete', id }).then((value) => { if (value) setBot(null); }); } } : undefined}>
      {bot.id && shownLearned && <LearnedList name={bot.name} view={shownLearned} busy={busy} onSwitch={(on) => void learn({ action: 'bot-learning-switch', botId: bot.id!, on })}
        onApprove={(item) => void learn({ action: 'bot-learning-approve', botId: bot.id!, id: item.id })} onUndo={(item) => void learn({ action: 'bot-learning-undo', botId: bot.id!, id: item.id }, item.kind)}
        onDismiss={(item) => void learn(item.status === 'offered' ? { action: 'bot-skill-dismiss', botId: bot.id!, routineId: item.routineId } : { action: 'bot-learning-dismiss', botId: bot.id!, id: item.id })}
        onReview={(item) => { if (item.skill) sheets.review({ id: bot.id!, name: bot.name }, item.routineId, item.routine, item.skill); }} />}
    </BotEditor></BotSheet>}
    {offer && <BotSheet busy={busy} onClose={() => setOffer(null)}><SkillOfferEditor name={offer.name} routine={offer.routine} skill={offer.skill} setSkill={(skill) => setOffer({ ...offer, skill })} busy={busy} error={error}
      onSave={() => void learn({ action: 'bot-skill-save', botId: offer.botId, routineId: offer.routineId, skill: offer.skill }).then((done) => { if (done) setOffer(null); })}
      onDismiss={() => void learn({ action: 'bot-skill-dismiss', botId: offer.botId, routineId: offer.routineId }).then((done) => { if (done) setOffer(null); })} onCancel={() => setOffer(null)} /></BotSheet>}
    {routine && <BotSheet busy={busy} onClose={() => setRoutine(null)}><RoutineEditor form={routine.form} engine={routine.engine} hook={data.webhook} setForm={(form) => setRoutine({ ...routine, form })} busy={busy} error={error} onSave={(run) => void saveRoutine(run)} onCancel={() => setRoutine(null)}
      bot={routineBot} canRun={!data.pausedAll && routineBot?.state !== 'paused'} held={routineBot ? pausedNote(routineBot, data.pausedAll) || undefined : undefined}
      fallback={data.bots.find((item) => item.id === routine.botId)?.webhook?.shown} onTest={() => routine.form.id ? hookTest(routine.botId, routine.form.id) : Promise.resolve(null)} onSecret={() => { if (routine.form.id) hookSecret(routine.botId, routine.form.id); }} /></BotSheet>}
    {runsBot && <BotSheet onClose={() => setRunsOf(null)}><RunsList bot={runsBot} runs={allRuns[runsBot.id] ?? []} cost={cost} busy={busy} pausedAll={data.pausedAll} held={pausedNote(runsBot, data.pausedAll) || undefined} error={error} onClose={() => setRunsOf(null)}
      onRunAgain={(routineId) => void botRunNow(runsBot.id, routineId)} onOpenChat={() => sheets.openChat(runsBot)} /></BotSheet>}
    {shows === 'wait' ? <p className="control-note bot-page-wait">Reading the bots…</p> : shows !== 'teams' ? <div className="bot-page-none"><div className="ui-card bot-empty"><div className="ui-empty"><BotIcon aria-hidden="true" /><strong>{shows === 'unread' ? 'The bots could not be read' : 'No bots yet'}</strong>
      {shows === 'unread' ? <p>Trace could not read the bots it keeps; why is said above. You can read them again, or make a new bot.</p>
        : <p>A bot is an agent with a name, its own instructions and one chat that stays, such as a release manager that checks the build every morning. Bots that work in one project folder make its team: add a team for a project, then its bots, or start from a ready-made routine.</p>}
      {shows !== 'unread' && <button type="button" className="button primary" onClick={sheets.addTeam}><Users aria-hidden="true" />Add a team</button>}
      <button type="button" className={shows === 'unread' ? 'button primary' : 'button secondary'} aria-keyshortcuts="N" title="New bot, from a ready-made routine (N)" onClick={newBot}><Plus aria-hidden="true" />New bot</button>
      {shows === 'unread' && <button type="button" className="button secondary" onClick={() => { setError(''); void refreshBots(); }}>Read again</button>}</div></div></div>
      : <BotTeams sheets={sheets} agentName={agentName} how={how} />}
  </section>;
}
