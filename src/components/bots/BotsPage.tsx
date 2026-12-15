import { useEffect, useMemo, useState } from 'react';
import { Bot as BotIcon, MessagesSquare, Pause, Play, Plus } from 'lucide-react';
import { BOT_HOOK_PORT, routineTargets, type BotData, type BotEngine, type BotSaved, type BotSkill, type BotView, type Routine } from '../../../shared/bots';
import type { BotLearningRequest, LearnedItem } from '../../../shared/bot-learning';
import type { DiscordView } from '../../../shared/bot-discord';
import { workbench } from '../../runtime/workbench';
import { openBotChat } from '../../runtime/bot-run';
import { useAgentStore } from '../../state/agent-store';
import { teamKey } from '../../../shared/bot-teams';
import { botAct, botLearn, botRunNow, loadBotLearned, loadBotRuns, refreshBots, selectBot, setBotData, useBotStore, watchBots } from '../../state/bot-store';
import { openSettings } from '../../state/settings-section';
import { BOT_KEY_OVERLAYS, botForm, BotEditor, botSave, BotSheet, ENGINE_NAMES, learnedSkillChange, LearnedList, NEW_BOT, NEW_ROUTINE, newBotKey, reveal, RoutineEditor, routineForm, routineSave, RunsList, SkillOfferEditor, useLostBotWarning } from '../BotsPanel';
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
export const pageShows = (loaded: boolean, failed: boolean, bots: number): 'teams' | 'none' | 'unread' | 'wait' => loaded ? bots ? 'teams' : 'none' : failed ? 'unread' : 'wait';
/** The team a saved bot is in now, when its save moved it (its folder was changed in All settings): the page follows it there. None when it stayed. */
export const movedTeam = (before: BotView['folder'] | undefined, after: BotView['folder'] | undefined) => before && after && teamKey(before) !== teamKey(after) ? teamKey(after) : null;

/**
 * Bots (docs/bots.md, sections 6 and 20): a team for each project, drawn from the bots themselves (BotTeams.tsx), with
 * the bots in the window's store (state/bot-store.ts). The host keeps the bots, the clock and the runs
 * (electron/services/bots/); a routine's message opens the bot's chat (src/runtime/bot-run.ts). A bot's settings, a
 * routine, its runs, New bot and a skill offered open in a side sheet (BotSheet), as they did on the page of cards.
 */
export function BotsPage() {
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
  const saveBot = () => { if (!bot) return; void botAct(botSave(bot)).then((value) => { if (!value) return; setBot(null); if (value.sendSecret) setSendSecret(value.sendSecret); if (value.warning) setError(value.warning); if (!bot.id) { const made = value.bots.find((item) => !data.bots.some((had) => had.id === item.id)); if (made) selectBot(made); return; }
    // The bot shown, saved into another folder, is in another team now: the page goes there with it, and its heading takes focus (the button that opened its settings may be gone).
    const after = value.bots.find((item) => item.id === bot.id);
    if (after && useBotStore.getState().member === bot.id && movedTeam(data.bots.find((item) => item.id === bot.id)?.folder, after.folder)) { selectBot(after); focusSoon(() => document.querySelector<HTMLElement>('.bot-main [data-bot-fallback]')); } }); };
  /** Saves the routine, then (Save and run now) runs it once: a new routine is the bot's last after the save. */
  const saveRoutine = async (run = false) => {
    if (!routine) return; const { botId, form } = routine; const value = await botAct(routineSave(botId, form, routine.engine)); if (!value) return;
    setRoutine(null); if (value.secret) setSecret(value.secret); if (value.sendSecret) setSendSecret(value.sendSecret); if (value.warning) setError(value.warning);
    const id = form.id ?? value.bots.find((item) => item.id === botId)?.routines.at(-1)?.id; if (run && id) await botRunNow(botId, id, true);
  };
  const newBot = () => { setError(''); setWizard(true); };
  // The sheets the teams open, the same functions on every draw: the teams are drawn again only when what they show changes, not with each key typed in a sheet's form.
  const sheets = useMemo<BotSheets>(() => ({
    openChat: (view) => { setError(''); void openBotChat(view).then((why) => { if (why) setError(why); }); },
    history: (view) => { setError(''); void loadBotRuns(view.id).then((list) => { if (list) setRunsOf(view.id); }); },
    settings: (view) => { setError(''); setRemoving(false); setBot(botForm(view)); void loadBotLearned(view.id); },
    editRoutine: (view: BotView, item: Routine) => { setError(''); setRoutine({ botId: view.id, form: routineForm(item, view.notify?.[item.id], view.webhooks?.[item.id]), engine: view.engine.engine }); },
    newRoutine: (view) => { setError(''); setRoutine({ botId: view.id, form: { ...NEW_ROUTINE(), target: routineTargets(view.engine.engine)[0] }, engine: view.engine.engine }); },
    review: (view, routineId, routineName, skill) => setOffer({ botId: view.id, name: view.name, routineId, routine: routineName, skill }),
    setSecret,
  }), []);
  const agentName = useMemo(() => (engine: BotEngine) => engine.engine === 'custom' ? agents.find((agent) => agent.id === engine.agent)?.look.name ?? 'Custom agent' : ENGINE_NAMES[engine.engine], [agents]);
  // N opens New bot (newBotKey): the page's one action, by key as well (the 1.72 audit).
  useEffect(() => { const key = (event: KeyboardEvent) => { if (!newBotKey(event, event.target as HTMLElement | null, Boolean(document.querySelector(BOT_KEY_OVERLAYS)))) return; event.preventDefault(); setError(''); setWizard(true); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, []);
  const how = useMemo(() => <HowThisWorks><ul className="bot-how">
    <li>A team is every bot that works in one project folder. Bots with a folder of their own are under Not in a project.</li>
    <li>Each bot has one chat that stays: it opens as a channel, and its routines write into it, or run on their own and report there.</li>
    <li>Routines never write into the chat while you are typing in it, and run with no more permission than the bot’s routine level, Ask unless you change it.</li>
    <li>{data.runnerRoutines ? 'While Trace is closed, the background runner keeps scheduled routines of Claude Code and Codex bots going on their own.' : 'Turn on Keep channels running after Trace quits (Settings) to keep scheduled routines going while Trace is closed.'} A scheduled time missed while Trace was closed runs once when Trace opens, however late; several missed times run once. Times that pass while a routine or bot is paused are not made up.</li>
  </ul></HowThisWorks>, [data.runnerRoutines]);
  const runsBot = runsOf ? data.bots.find((item) => item.id === runsOf) : undefined;
  // A sheet that is really open: a bot deleted elsewhere while its runs were open closes that sheet, and the page says its errors again.
  const sheet = Boolean(bot || routine || runsBot || wizard || offer); const shows = pageShows(loaded, Boolean(error), data.bots.length);
  const shownLearned = bot?.id ? learned[bot.id] : undefined;

  return <section className="bots-panel">
    <div className="bot-page-top"><header className="ui-page-head"><span className="ui-page-icon" aria-hidden="true"><BotIcon /></span><div><h1>Bots</h1><p>A team for each project. This page shows every team, whichever project your channels have open.</p></div>
      <div className="ui-page-actions">
        {/* Discord (docs/bots.md, section 18): connect it from here; once connected, where it stands opens Settings → Discord. */}
        {data.discord && (data.discord.state === 'off' ? <button type="button" className="button secondary" onClick={() => openSettings('discord')}><MessagesSquare aria-hidden="true" />Connect Discord</button>
          : <button type="button" className="quiet-button" onClick={() => openSettings('discord')}><MessagesSquare aria-hidden="true" />Discord: {data.discord.state === 'connected' && data.discord.server ? data.discord.server : DISCORD_STATE[data.discord.state][0]}</button>)}
        <button type="button" className="button secondary" aria-disabled={busy || undefined} onClick={() => void botAct({ action: 'bot-pause-all', paused: !data.pausedAll })}>{data.pausedAll ? <><Play aria-hidden="true" />Resume all</> : <><Pause aria-hidden="true" />Pause all</>}</button>
        {/* With no bots, the empty card below holds New bot: a page shows its action once (Midnight, section 6). */}
        {data.bots.length > 0 && <button type="button" className="button primary" aria-keyshortcuts="N" title="New bot (N)" onClick={newBot}><Plus aria-hidden="true" />New bot</button>}
      </div></header></div>
    {(data.pausedAll || (error && !sheet) || secret || sendSecret) && <div className="bot-page-notes">
      {data.pausedAll && <p className="ui-banner warning" role="status">Every bot is paused. Nothing runs, Run now included, until you press Resume all.</p>}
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
    {wizard && <BotSheet busy={wizardBusy} onClose={() => setWizard(false)}><BotWizard bots={data.bots} pausedAll={data.pausedAll} agents={chatAgents} onData={taken} onBusy={setWizardBusy} onLost={(text) => useLostBotWarning.setState({ text })} onScratch={() => { setWizard(false); setBot(NEW_BOT()); }} onClose={() => setWizard(false)} /></BotSheet>}
    {bot && <BotSheet busy={busy} onClose={() => setBot(null)}><BotEditor form={bot} setForm={setBot} agents={chatAgents} bots={data.bots.map((item) => ({ id: item.id, name: item.name }))} busy={busy} error={error} onSave={saveBot} onCancel={() => setBot(null)}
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
      bot={data.bots.find((item) => item.id === routine.botId)} canRun={!data.pausedAll}
      fallback={data.bots.find((item) => item.id === routine.botId)?.webhook?.shown} onTest={() => routine.form.id ? hookTest(routine.botId, routine.form.id) : Promise.resolve(null)} onSecret={() => { if (routine.form.id) hookSecret(routine.botId, routine.form.id); }} /></BotSheet>}
    {runsBot && <BotSheet onClose={() => setRunsOf(null)}><RunsList bot={runsBot} runs={allRuns[runsBot.id] ?? []} busy={busy} pausedAll={data.pausedAll} error={error} onClose={() => setRunsOf(null)}
      onRunAgain={(routineId) => void botRunNow(runsBot.id, routineId)} onOpenChat={() => sheets.openChat(runsBot)} /></BotSheet>}
    {shows === 'wait' ? <p className="control-note bot-page-wait">Reading the bots…</p> : shows !== 'teams' ? <div className="bot-page-none"><div className="ui-card bot-empty"><div className="ui-empty"><BotIcon aria-hidden="true" /><strong>{shows === 'unread' ? 'The bots could not be read' : 'No bots yet'}</strong>
      {shows === 'unread' ? <p>Trace could not read the bots it keeps; why is said above. You can read them again, or make a new bot.</p>
        : <p>A bot is an agent with a name, its own instructions and one chat that stays, such as a release manager that checks the build every morning. Bots that work in one project folder make its team.</p>}
      <button type="button" className="button primary" aria-keyshortcuts="N" title="New bot (N)" onClick={newBot}><Plus aria-hidden="true" />New bot</button>
      {shows === 'unread' && <button type="button" className="button secondary" onClick={() => { setError(''); void refreshBots(); }}>Read again</button>}</div></div></div>
      : <BotTeams sheets={sheets} agentName={agentName} how={how} />}
  </section>;
}
