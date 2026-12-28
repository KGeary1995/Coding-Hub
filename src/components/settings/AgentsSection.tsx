import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { create } from 'zustand';
import { ArrowLeft, ChartColumn, ChevronRight, CircleUserRound, Bot, Info, Monitor, Power, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { AccountConnection } from '../../../shared/accounts';
import type { CLIEngine, Session } from '../../../shared/types';
import { readingTime, type PlanLimits } from '../../../shared/plan-limits';
import type { AgentEntry } from '../../../shared/agents';
import { BUILT_IN_ENGINES, ENGINE_PREFERENCE, ENGINE_TITLE } from '../../../shared/engine-use';
import { useHubStore } from '../../state/hub-store';
import { useEngineUse } from '../../state/engine-use';
import { channelsOf, useWorkspaceStore } from '../../state/workspace-store';
import { usePlanLimits } from '../../state/plan-limits-store';
import { refreshAgents, setAgents, useAgentStore } from '../../state/agent-store';
import { refreshClaudeProfiles, useAccountStore } from '../../state/account-store';
import { inWindow, usageTotals } from '../../state/usage-summary';
import { openSettings } from '../../state/settings-section';
import { refreshEngines } from '../../runtime/use-native-host';
import { workbench } from '../../runtime/workbench';
import { useAdvanced } from '../../state/simple-mode';
import type { AgentList } from '../../../shared/agents';
import { updateWords, type AgentUpdateStatus } from '../../../shared/agent-updates';
import { EngineAvatar } from '../tile/EngineAvatar';
import { LevelMeter } from '../LevelMeter';
import { HowThisWorks } from '../HowThisWorks';
import { EngineHealth } from '../EngineHealth';
import { Switch } from '../Switch';
import { AddAgentCard, AgentDefinitionCard, RemoveAgent } from '../agents/AgentsPanel';
import { PrefSwitch, SavedNote, SettingsCard, SwitchRow, savePreferences, useSave } from './SettingRows';
import { accountWord, onButMissing, versionWord } from './agent-status';
export { onButMissing } from './agent-status';

/** The CLIs' sign-ins. Reading them runs each CLI, so they are read when Settings opens and again on leaving Accounts. */
export const useAccountStatus = create<{ accounts: AccountConnection[] | null }>(() => ({ accounts: null }));
export function refreshAccountStatus() {
  void window.codingHub?.accounts({ action: 'status' }).then((result) => { if (result.ok) useAccountStatus.setState({ accounts: result.value as AccountConnection[] }); }).catch(() => {});
}

const NOTE: Record<CLIEngine, string> = { claude: 'Terminal and chat channels, Round Tables, usage and memory.', codex: 'Terminal and chat channels, Round Tables, usage and memory.', gemini: 'Terminal and chat channels and Round Tables.' };
const live = (session: Session) => session.status === 'starting' || session.status === 'running' || session.status === 'waiting';
/** The channels of one agent: a built-in engine's, or an added agent's (`custom` with its id). */
function agentChannels(sessions: Session[], engine: CLIEngine | 'custom', agentId?: string) {
  return channelsOf(sessions).map((session, index) => ({ session, number: index + 1 })).filter(({ session }) => session.config.engine === engine && (engine !== 'custom' || (session.config.engine === 'custom' && session.config.agentId === agentId)));
}
/** The plan limits to draw for an agent: its default sign-in's, else the first it has. Hermes Agent's are its provider's. */
function limitsFor(all: PlanLimits[], engine: PlanLimits['engine']) { const own = all.filter((item) => item.engine === engine && item.windows.length); return own.find((item) => item.account === 'Default') ?? own[0] ?? null; }
/**
 * A built-in agent switched on that is not installed here: said on its card and its page, calmly (not a warning: an agent
 * you have not installed is not a fault), with How to install, which opens Accounts at its install line and page. The switch
 * stays on (the owner's choice): it takes effect as soon as the CLI is there, and turning it off hides this line.
 */
export function NotInstalled({ engine }: { engine: CLIEngine }) {
  return <p className="tr-agent-missing" role="note"><Info aria-hidden="true" /><span>Not installed on this computer yet. New channels can use {ENGINE_TITLE[engine]} once it is.<button type="button" className="quiet-button small" onClick={() => openSettings('accounts')}>How to install</button></span></p>;
}
const customState = (agent: AgentEntry) => agent.problem ? { word: 'Needs a fix', tone: 'warning' } : agent.active ? { word: 'On', tone: 'success' } : { word: 'Off', tone: 'neutral' };

/** A built-in engine's on/off (Use Claude Code…), saved as it is pressed. */
function EngineSwitch({ engine, withLabel = false }: { engine: CLIEngine; withLabel?: boolean }) {
  const on = useEngineUse()[engine]; const save = useSave(); const label = `Use ${ENGINE_TITLE[engine]}`; const id = `use-${engine}${withLabel ? '-page' : ''}`;
  return <span className="tr-agent-on"><SavedNote shown={save.saved} />{withLabel && <label htmlFor={id}>{label}</label>}<Switch id={id} label={withLabel ? undefined : label} checked={on} busy={save.busy} onChange={(next) => void save.run(() => savePreferences({ [ENGINE_PREFERENCE[engine]]: next }, label, next ? 'On' : 'Off'))} />{save.error && <span className="error-message" role="alert">{save.error}</span>}</span>;
}
/** An earlier reading kept while the check cannot read it (keptReading): when it was read, and why, as Usage says it. */
export function KeptNote({ limits }: { limits: PlanLimits }) { return limits.kept ? <small className="tr-agent-kept" title={limits.kept}>as of {readingTime(limits.checkedAt)}</small> : null; }
function Limits({ limits, segments }: { limits: PlanLimits | null; segments: number }) {
  // Meters only where the CLI reports a share of a real limit (AGENTS.md rule 7).
  return limits ? <>{limits.windows.map((window) => <span key={window.label} className={`tr-agent-limit${limits.kept ? ' kept' : ''}`}>{window.label} <LevelMeter percent={window.usedPercent} segments={segments} label={`${window.label} limit used`} /> {Math.round(window.usedPercent)}%</span>)}<KeptNote limits={limits} /></> : null;
}

/** One agent's card: its on/off, sign-in, channels, plan limits where it has them, version, its page, and an added one's Remove agent. */
function AgentCard({ name, kind, avatar, tone, off, toggle, facts, page, actions, warning }: { name: string; kind: string; avatar: ReactNode; tone: string; off: boolean; toggle: ReactNode; facts: [string, ReactNode][]; page: string; actions?: ReactNode; warning?: ReactNode }) {
  return <article className={`tr-agent-card${off ? ' off' : ''}`} style={{ '--edge': tone } as CSSProperties} data-setting={name} data-help={`${name}: its on/off, sign-in, channels and version. Its page has the rest.`}>
    <div className="tr-agent-head">{avatar}<div><strong>{name}</strong><small>{kind}</small></div>{toggle}</div>
    <dl className="tr-agent-facts">{facts.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>{warning}
    <div className="tr-agent-actions"><button type="button" className="button secondary small tr-agent-open" onClick={() => openSettings('agents', page)}>{name} settings<ChevronRight aria-hidden="true" /></button>{actions}</div>
  </article>;
}
function YourAgents() {
  const use = useEngineUse(); const accounts = useAccountStatus((state) => state.accounts); const engines = useWorkspaceStore((state) => state.engines); const sessions = useWorkspaceStore((state) => state.sessions);
  const limits = usePlanLimits((state) => state.limits); const agents = useAgentStore((state) => state.agents);
  const running = (list: { session: Session }[]) => { const count = list.filter(({ session }) => live(session)).length; return count ? `${count} running` : 'None running'; };
  // The agents' cards stand on the section itself, under a heading, not in a card of their own (a card in a card).
  return <section className="tr-agent-group tr-wide" aria-labelledby="your-agents-title">
    <div className="tr-agent-group-head"><Bot aria-hidden="true" /><h3 id="your-agents-title">Your agents</h3></div>
    <p className="tr-card-caption">Switch one off and it is not offered for new channels, Round Table seats or plan limits. Its open channels keep working.</p>
    {BUILT_IN_ENGINES.every((engine) => !use[engine]) && <p className="ui-banner warning" role="alert"><TriangleAlert aria-hidden="true" /><span>Every built-in engine is off: new channels can only be terminals and the agents you added.</span></p>}
    <div className="tr-agent-cards">
      {BUILT_IN_ENGINES.map((engine) => { const info = engines.find((item) => item.engine === engine); const connection = accounts?.find((item) => item.provider === engine && !item.profileId); const account = accountWord(connection); const plan = limitsFor(limits, engine);
        return <AgentCard key={engine} name={ENGINE_TITLE[engine]} kind="Built in" avatar={<EngineAvatar engine={engine} size="large" />} tone={`var(--tr-ch-${engine})`} off={!use[engine]} toggle={<EngineSwitch engine={engine} />} page={`agent:${engine}`} warning={onButMissing(use[engine], connection) ? <NotInstalled engine={engine} /> : undefined}
          facts={[['Account', <span className={`ui-badge dot ${account.tone}`}>{account.word}</span>], ['Channels', running(agentChannels(sessions, engine))], ...(plan ? [['Limits', <Limits limits={plan} segments={6} />] as [string, ReactNode]] : []), ['Version', versionWord(info)]]} />; })}
      {agents.map((agent) => { const state = customState(agent); const plan = agent.id === 'hermes' && agent.active ? limitsFor(limits, 'hermes') : null;
        return <AgentCard key={agent.id} name={agent.look.name} kind="Added" avatar={<EngineAvatar engine="custom" agentId={agent.id} size="large" />} tone={agent.look.color} off={!agent.active} page={`agent:${agent.id}`}
          toggle={<span className="tr-agent-on"><span className={`ui-badge dot ${state.tone}`}>{state.word}</span></span>} actions={<RemoveAgent agent={agent} />}
          facts={[['Account', agent.id === 'hermes' ? 'Signs in on its own' : 'Its own'], ['Channels', running(agentChannels(sessions, 'custom', agent.id))], ...(plan ? [['Limits', <Limits limits={plan} segments={6} />] as [string, ReactNode]] : []), ['Program', <code title={agent.program ?? undefined}>{agent.definition?.program.command ?? '—'}</code>]]} />; })}
    </div>
  </section>;
}

/** A time in an update line: "at 14:05" today, "on 12 Dec at 14:05" before. */
function updateTime(iso: string) {
  const at = new Date(iso); const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} at ${time}`;
}
/**
 * Keeping the CLIs up to date (cli/agent-updates.ts): the switch, then one line per agent. Update now runs the same check
 * as the automatic one; the lines are read again every few seconds while it runs.
 */
function AgentUpdatesCard() {
  const [status, setStatus] = useState<AgentUpdateStatus | null>(null); const [error, setError] = useState('');
  const read = (action: 'cli-updates' | 'cli-updates-run') => workbench<AgentUpdateStatus>({ action }).then((value) => { setStatus(value); setError(''); }, (e: unknown) => setError(e instanceof Error ? e.message : 'Trace could not check for updates.'));
  useEffect(() => { void read('cli-updates'); }, []);
  const checking = Boolean(status?.checking);
  useEffect(() => { if (!checking) return; const timer = window.setInterval(() => void read('cli-updates'), 3000); return () => window.clearInterval(timer); }, [checking]);
  return <SettingsCard title="Updates" icon={RefreshCw} caption="Trace updates each agent quietly, only while none of its channels or bots is running."
    actions={<button type="button" className="button secondary small" disabled={!status || checking || status.test} onClick={() => void read('cli-updates-run')}><RefreshCw aria-hidden="true" />{checking ? 'Checking…' : 'Update now'}</button>}>
    <PrefSwitch field="updateAgents" label="Keep Claude Code, Codex and Gemini CLI up to date" hint="Checks a few minutes after Trace starts, then every 6 hours." />
    {status && <ul className="ui-list">{status.agents.map((line) => <li key={line.engine} className="ui-row"><EngineAvatar engine={line.engine} size="" /><span className="ui-row-main"><strong>{ENGINE_TITLE[line.engine]}</strong><small>{line.version ? `Version ${line.version}. ` : ''}{updateWords(line, updateTime)}</small></span></li>)}</ul>}
    {error && <p className="error-message" role="alert">{error}</p>}
  </SettingsCard>;
}

/** What every agent may do (the owner's choice: one switch for suggestions in Codex and Gemini chats, shown once, here). */
export function MayDoCard() {
  const advanced = useAdvanced(); const suggest = useHubStore((state) => state.preferences.suggestReplies !== false); const others = useHubStore((state) => state.preferences.suggestRepliesOthers === true);
  return <SettingsCard title="What agents may do" icon={ShieldCheck} caption="For every agent. Each agent's page shows how these reach it." className="tr-may-do">
    <PrefSwitch field="safeActions" label="Let agents run safe commands without asking" hint="Look-only commands, tests and builds skip the prompt." applies="New channels use this." help="At Allow edits, Claude Code and Gemini run commands that only look at the project (git status, diff and log, ls) or run its own tests, checks and build without asking first. Anything else still asks: installing, deleting, pushing, other programs. Codex already works this way." />
    <PrefSwitch field="suggestReplies" label="Suggest your next message after each reply" hint="In chats, a suggestion shows greyed in the empty message box: press Tab to put it there, then edit or send it. Claude Code makes it with one more small request per reply, from your plan's usage." applies="New Claude chats use this." />
    <SwitchRow label="Also in Codex and Gemini chats" checked={suggest && others} disabled={!suggest} hint="Also names the channel by what it is about. Trace asks a small model through the same CLI, with only the last message and reply: about 24,000 tokens (under $0.002) a reply with Codex, about 16,500 (about $0.03) with Gemini. Counted in the chat's usage." onChange={(next) => savePreferences({ suggestRepliesOthers: next }, 'Also in Codex and Gemini chats', next ? 'On' : 'Off')} />
    <PrefSwitch field="taskTools" label="Let agents read and update Tasks" hint="Agents can't move a task to Done or remove it: you do, or Trace once its pull request is merged." applies="New channels use this." />
    <PrefSwitch field="watchVideos" label="Let agents watch and listen to videos" hint="Give an agent a video and it goes through every frame, with the words and sounds beside them. Long videos use a lot of your plan, so it says how much first. Needs ffmpeg and Python on this computer. Hearing needs macOS 26, except in Gemini." applies="New channels use this." />
    {advanced && <PrefSwitch field="channelTools" on={(value) => value === true} advanced label="Let agents see and message other channels" hint="Each tool asks first unless at Full access." applies="New channels use this." />}
    <HowThisWorks><p>Commands: at Allow edits, Claude Code and Gemini run commands that only look at the project (git status, diff and log, ls) or run its own tests, checks and build (npm test, npm run typecheck, lint and build, cargo, go, pytest, dotnet) without asking you first; Gemini only as written there, without extra options. Anything else still asks: installing, deleting, pushing, other programs. Codex already works this way.</p>{advanced && <p>Other channels: each Claude Code and Codex channel gets four tools: list this computer's channels, read another's last replies, send another a message (marked as from that channel's agent, not from you), and wait for another's turn to end. An agent cannot message its own channel, a stopped one, or one waiting for you to answer an approval. Turning it off stops the tools at once.</p>}<p>Tasks: each Claude Code and Codex channel gets three tools for the Tasks board of the project it works in: list its tasks, add one to To do (marked as added by that channel), and move one to Working or Ready for review with a note signed by the channel. Codex lists tasks without asking and asks before adding or changing one; Claude Code asks for each, unless the channel runs at Full access. Turning it off stops the tools at once.</p></HowThisWorks>
  </SettingsCard>;
}

/** Settings → Agents: the agents as cards, their updates, what they may do, and adding one; Local engines with advanced tools. */
export function AgentsSection() {
  const advanced = useAdvanced();
  useEffect(() => { void refreshAgents(); }, []);
  return <><YourAgents /><AgentUpdatesCard /><MayDoCard /><AddAgentCard />{advanced && <EngineHealth detailed />}</>;
}

/** The agents as tabs over an agent's page: one click to the next agent. */
function AgentTabs({ current }: { current: string }) {
  const use = useEngineUse(); const agents = useAgentStore((state) => state.agents);
  const tabs = [...BUILT_IN_ENGINES.map((engine) => ({ id: engine, name: ENGINE_TITLE[engine], avatar: <EngineAvatar engine={engine} />, off: !use[engine] })), ...agents.map((agent) => ({ id: agent.id, name: agent.look.name, avatar: <EngineAvatar engine="custom" agentId={agent.id} />, off: !agent.active }))];
  return <nav className="tr-agent-tabs" aria-label="Agents">{tabs.map((tab) => <button key={tab.id} type="button" aria-current={tab.id === current ? 'page' : undefined} onClick={() => openSettings('agents', `agent:${tab.id}`)}>{tab.avatar}{tab.name}{tab.off && <span className="tr-agent-tab-off">Off</span>}</button>)}</nav>;
}
/** An agent's "Now": today's tokens and cost here, its channels, and its plan limits where it has any. */
function NowCard({ records, channels, limits, note }: { records: ReturnType<typeof useHubStore.getState>['usage']; channels: { session: Session; number: number }[]; limits: PlanLimits | null; note?: string }) {
  const totals = usageTotals(inWindow(records, 1)); const tokens = totals.input + totals.output;
  return <SettingsCard title="Now" icon={ChartColumn}>
    <div className="tr-agent-stats"><div><small>Today</small><b>{tokens >= 1e6 ? `${(tokens / 1e6).toFixed(2)}M` : tokens >= 1e3 ? `${Math.round(tokens / 1e3)}k` : tokens}</b><small>new tokens on this computer</small></div><div><small>Cost today</small><b>{totals.cost === null ? '—' : `$${totals.cost.toFixed(2)}`}</b><small>estimated</small></div></div>
    <p className="tr-agent-channels">{channels.filter(({ session }) => live(session)).length ? channels.filter(({ session }) => live(session)).map(({ session, number }) => <span key={session.id}><b>CH{number}</b> {session.status === 'waiting' ? 'Needs you' : session.status === 'starting' ? 'Starting' : 'Working'}</span>) : <span>No channels running</span>}</p>
    {limits ? <div className={`tr-agent-limits${limits.kept ? ' kept' : ''}`} aria-label="Plan limits">{limits.windows.map((window) => <div key={window.label}><span>{window.label}</span><LevelMeter percent={window.usedPercent} segments={20} label={`${window.label} limit used`} /><b>{Math.round(window.usedPercent)}%</b></div>)}<KeptNote limits={limits} /></div> : note && <p className="ui-hint">{note}</p>}
  </SettingsCard>;
}
/** How the settings every agent shares reach this one, each read from the setting itself; changed in What agents may do. */
function SharedCard({ engine }: { engine: CLIEngine | 'custom' }) {
  const p = useHubStore((state) => state.preferences); const word = (on: boolean) => <span className={`ui-badge dot ${on ? 'success' : 'neutral'}`}>{on ? 'On' : 'Off'}</span>;
  const rows: [string, ReactNode][] = [
    ['Safe commands without asking', engine === 'codex' ? 'Codex already works this way' : engine === 'custom' ? 'As its own settings say' : word(p.safeActions !== false)],
    ...(engine === 'custom' ? [] : [['Suggested replies', word(p.suggestReplies !== false && (engine === 'claude' || p.suggestRepliesOthers === true))] as [string, ReactNode]]),
    ...(engine === 'claude' || engine === 'codex' ? [['Automatic shared memory', word(p.automaticMemory !== false)], ['Read and update Tasks', word(p.taskTools !== false)]] as [string, ReactNode][] : []),
    ['Watch and listen to videos', word(p.watchVideos !== false)],
  ];
  return <SettingsCard title="What it may do" icon={ShieldCheck} caption="The same for every agent, so they are set once, in the Agents section.">
    <dl className="settings-facts">{rows.map(([term, value]) => <div key={term} className="tr-fact"><dt>{term}</dt><dd>{value}</dd></div>)}</dl>
    <div className="ui-actions"><button type="button" className="button secondary small" onClick={() => { openSettings('agents'); window.setTimeout(() => document.querySelector('.tr-may-do')?.scrollIntoView({ block: 'start' }), 50); }}>Change for every agent<ChevronRight aria-hidden="true" /></button></div>
  </SettingsCard>;
}

/** One agent's page, a step below Agents: everything about it in one place (option B's agent pages, in option A's frame). */
export function AgentPage({ id }: { id: string }) {
  const engine = (BUILT_IN_ENGINES as readonly string[]).includes(id) ? id as CLIEngine : null;
  const agent = useAgentStore((state) => state.agents.find((item) => item.id === id)); const sessions = useWorkspaceStore((state) => state.sessions); const usage = useHubStore((state) => state.usage);
  const limits = usePlanLimits((state) => state.limits); const accounts = useAccountStatus((state) => state.accounts); const engines = useWorkspaceStore((state) => state.engines); const profiles = useAccountStore((state) => state.profiles); const use = useEngineUse();
  useEffect(() => { if (engine === 'claude') void refreshClaudeProfiles(); }, [engine]);
  const back = <nav className="tr-crumb" aria-label="Where you are"><button type="button" onClick={() => openSettings('agents')}><ArrowLeft aria-hidden="true" />Agents</button><ChevronRight aria-hidden="true" /><span aria-current="page">{engine ? ENGINE_TITLE[engine] : agent?.look.name ?? 'Agent'}</span></nav>;
  if (!engine && !agent) return <>{back}<div className="ui-empty"><Bot aria-hidden="true" /><h3>This agent is not on this computer</h3><p>It was removed, or not added here. Add it under Agents.</p></div></>;
  if (engine) {
    const account = accounts?.find((item) => item.provider === engine && !item.profileId); const state = accountWord(account); const info = engines.find((item) => item.engine === engine); const on = use[engine];
    // The agents' tabs are the title card's foot, so the page's name is said once above its cards (it was four times).
    return <>{back}
      <header className="tr-agent-title" style={{ '--edge': `var(--tr-ch-${engine})` } as CSSProperties}><EngineAvatar engine={engine} size="large" /><div><h2 id="settings-page-title" tabIndex={-1}>{ENGINE_TITLE[engine]} <span className="ui-badge neutral">Built in</span></h2><p>{NOTE[engine]}</p></div><EngineSwitch engine={engine} withLabel />{onButMissing(on, account) && <NotInstalled engine={engine} />}<AgentTabs current={engine} /></header>
      <div className="tr-settings-cards three">
        <SettingsCard title="Account" icon={CircleUserRound} actions={<button type="button" className="button secondary small" onClick={() => openSettings('accounts')}>{state.word === 'Signed in' ? 'Accounts' : 'Sign in'}</button>}>
          <ul className="ui-list"><li className="ui-row tr-agent-account"><EngineAvatar engine={engine} size="" /><span className="ui-row-main"><strong>{ENGINE_TITLE[engine]}</strong><small>{account && !account.installed ? 'Not installed on this computer.' : account?.message ?? 'Checking the sign-in…'} Credentials stay with {ENGINE_TITLE[engine]} on this computer.</small></span><span className={`ui-badge dot ${state.tone}`}>{state.word}</span></li></ul>
        </SettingsCard>
        <NowCard records={usage.filter((record) => record.engine === engine)} channels={agentChannels(sessions, engine)} limits={limitsFor(limits, engine)} note={engine === 'gemini' ? 'Gemini CLI reports its limits per model group, under Usage.' : undefined} />
        {<SettingsCard title={(engine === 'claude' ? 'Claude' : ENGINE_TITLE[engine]) + ' account profiles'} icon={CircleUserRound} caption="Choose a sign-in in each channel’s settings." actions={<button type="button" className="button secondary small" onClick={() => openSettings('accounts')}>Manage in Accounts</button>}>
          <ul className="ui-list"><li className="ui-row"><span className="ui-row-main"><strong>Default</strong><small>The CLI's own login</small></span></li>{profiles.filter((p) => (p.provider ?? 'claude') === engine).map((profile) => <li key={profile.id} className="ui-row"><span className="ui-row-main"><strong>{profile.name}</strong><small>Its own sign-in and settings</small></span></li>)}</ul>
        </SettingsCard>}
        <SharedCard engine={engine} />
        <SettingsCard title="Installed" icon={Monitor} actions={<button type="button" className="button secondary small" disabled={!window.codingHub} onClick={() => void refreshEngines()}><RefreshCw aria-hidden="true" />Check again</button>}>
          <dl className="settings-facts"><div className="tr-fact"><dt>Version</dt><dd>{versionWord(info)}</dd></div><div className="tr-fact"><dt>Found at</dt><dd><code>{info?.executable ?? '—'}</code></dd></div></dl>
        </SettingsCard>
      </div></>;
  }
  const custom = agent!; const state = customState(custom);
  return <>{back}
    <header className="tr-agent-title" style={{ '--edge': custom.look.color } as CSSProperties}><EngineAvatar engine="custom" agentId={custom.id} size="large" /><div><h2 id="settings-page-title" tabIndex={-1}>{custom.look.name} <span className="ui-badge neutral">Added</span></h2><p>{custom.problem ?? custom.program ?? 'An agent you added.'}</p></div>
      <span className="tr-agent-on"><span className={`ui-badge dot ${state.tone}`}>{state.word}</span>{custom.definition && <TurnOnOff id={custom.id} on={custom.active} />}<RemoveAgent agent={custom} /></span><AgentTabs current={custom.id} /></header>
    <div className="tr-settings-cards three">
      <NowCard records={usage.filter((record) => custom.id === 'hermes' ? record.engine === 'hermes' : record.engine === 'custom' && record.agent === custom.look.name)} channels={agentChannels(sessions, 'custom', custom.id)} limits={custom.id === 'hermes' && custom.active ? limitsFor(limits, 'hermes') : null} note={custom.id === 'hermes' ? 'Hermes Agent signs in on its own; Trace never sees its credentials.' : undefined} />
      <SharedCard engine="custom" />
      <AgentDefinitionCard agentId={custom.id} />
    </div></>;
}
/** Turns an added agent on (the host confirms the command it runs first) or off: its running channels go on, and none starts. */
export function TurnOnOff({ id, on }: { id: string; on: boolean }) {
  const save = useSave();
  return <><button type="button" className="button secondary small" aria-disabled={save.busy || undefined} onClick={() => save.busy || void save.run(async () => setAgents(await workbench<AgentList>({ action: on ? 'agent-deactivate' : 'agent-activate', id })))}><Power aria-hidden="true" />{on ? 'Turn off' : 'Turn on'}</button>{save.error && <span className="error-message" role="alert">{save.error}</span>}</>;
}
