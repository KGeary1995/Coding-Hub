import { lazy, Suspense, useEffect, useId, useState, type FocusEvent, type ReactNode } from 'react';
import { ArrowLeft, Bell, BookOpen, ChevronRight, Cloud, Coins, Eye, GitPullRequest, Power, ScrollText, TerminalSquare } from 'lucide-react';
import type { PriceRate } from '../../../shared/hub';
import type { SettingsSectionId } from '../../../shared/settings-index';
import type { BotData } from '../../../shared/bots';
import { CLOCK_TIME, type QuietHours } from '../../../shared/bot-notify';
import { localZone } from '../../../shared/cron';
import { useHubStore } from '../../state/hub-store';
import { useAdvanced } from '../../state/simple-mode';
import { openSettings, recordChange } from '../../state/settings-section';
import { workbench } from '../../runtime/workbench';
import { MAC } from '../platform';
import { HowThisWorks } from '../HowThisWorks';
import { AccessibilityControls } from '../AccessibilityControls';
import { AutoApplyRules, RulesPanel } from '../RulesPanel';
import { useRulesDraft } from '../../state/rules-draft';
import { LocalStorageCard, MemoryPanel, PricingEditor } from '../HubPanels';
import { ToolsPanel } from '../ToolsPanel';
import { TracePlugins } from '../TracePlugins';
import { VSCodeCard } from '../VSCodeCard';
import { EventHooksCard } from '../EventHooksCard';
import { WorktreeManager } from '../WorktreeManager';
import { PhoneAccessCard } from '../PhoneAccess';
import { AssistantsCard } from '../Assistants';
import { OtherComputersCard } from '../OtherComputers';
import { DeviceSyncCard } from '../DeviceSync';
import { UpdatesPanel } from '../UpdatesPanel';
import { LocalBackupCard, RunningApplicationCard, useRuntimeBackup } from '../RuntimeBackupPanel';
import { Support } from '../WorkflowCenter';
import { AgentPage, AgentsSection } from './AgentsSection';
import { BlockRow, FieldRow, PrefFolder, PrefNumber, PrefSwitch, SavedNote, SettingsCard, SwitchRow, savePreferences, useSave, useSyncKey } from './SettingRows';

/** Accounts (with its sign-in terminal, xterm) and Discord, each loaded when its section first opens, not with Settings. */
const AccountsPanel = lazy(() => import('../AccountsPanel').then((module) => ({ default: module.AccountsPanel })));
const DiscordCard = lazy(() => import('../DiscordSetup').then((module) => ({ default: module.DiscordCard })));

/** A page moved here from Agent setup, as it was: its own heading names it inside the section (styles/settings.css). */
function Embedded({ children, flat = false }: { children: ReactNode; flat?: boolean }) { return <div className={`tr-embed tr-wide${flat ? ' flat' : ''}`}>{children}</div>; }

function MemorySection({ page, asked }: { page: string | null; asked: boolean }) {
  // A kept rules draft keeps its panel, also with advanced tools turned off, until it is saved or discarded.
  const kept = useRulesDraft((state) => state.text !== null); const advanced = useAdvanced() || asked || kept;
  if (page === 'notes') return <><nav className="tr-crumb" aria-label="Where you are"><button type="button" onClick={() => openSettings('memory')}><ArrowLeft aria-hidden="true" />Memory and rules</button><ChevronRight aria-hidden="true" /><span aria-current="page">Shared memory notes</span></nav><Embedded><MemoryPanel /></Embedded></>;
  return <>
    <SettingsCard title="Shared memory" icon={BookOpen} wide={advanced} caption="Decisions, checks and remaining work, carried between Claude Code and Codex channels.">
      <PrefSwitch field="automaticMemory" label="Automatic shared memory for every project" hint="Agents get recent handoff notes and save a summary." applies="New channels use this." help="Each Claude Code and Codex channel started here gets the project's recent handoff notes and the memory tools, and a summary note is saved when it ends. Project files are not changed." />
      <BlockRow label="Shared memory notes" hint="Pinned decisions, open items and handoffs, the project key, Google Drive sync, and memory for CLIs run outside Trace." help="The notes are what agents wrote, not settings: they open as their own page, as Needs you opens them.">
        <div className="ui-actions"><button type="button" className="button secondary" onClick={() => openSettings('memory', 'notes')}>Open shared memory notes<ChevronRight aria-hidden="true" /></button></div>
      </BlockRow>
    </SettingsCard>
    {/* With the Shared rules panel shown, the switch is in it (its When they take effect card). */}
    {advanced ? <Embedded><RulesPanel /></Embedded> : <SettingsCard title="Shared rules" icon={ScrollText} caption="The instructions both engines follow, kept in each project's CLAUDE.md and AGENTS.md."><AutoApplyRules /></SettingsCard>}
  </>;
}

function TasksSection() {
  const advanced = useAdvanced();
  return <>
    <SettingsCard title="Tasks and pull requests" icon={GitPullRequest} caption="What Trace does by itself around a task's work.">
      <PrefSwitch field="autoChecks" label="Check the project after each agent turn" hint="Runs the project's own checks, as you, and sends a failure back to the agent, up to 3 times." />
      <PrefSwitch field="worktreeSetup" label="Set up new worktrees before their agent starts" hint="Installs a new worktree's dependencies from its lockfile (npm ci, pnpm, yarn or bun), as you, without asking. Installing runs the project's and its packages' own install scripts, as automatic checks run its scripts." />
      <PrefSwitch field="taskPullRequests" label="Open a pull request when a task is ready for review" hint="Commits all changes and pushes a new branch to GitHub, never to main and never forced." />
      <PrefSwitch field="watchPullRequests" label="Watch each task's pull request" hint="Every 2 minutes: failing checks go back to the agent to fix; passing checks, reviews and a merge come to you." />
      <PrefSwitch field="autoCleanup" label="Clean up finished work by itself" hint="When a task's pull request is merged, the task moves to Done and its worktree is removed if nothing in it would be lost." />
      <HowThisWorks><p>Pull requests: when a task moves to Ready for review in a project on GitHub, Trace waits for the project's checks to pass, then commits all the project's changes, pushes them to a new branch on GitHub and opens a pull request with a summary for you to merge. It needs GitHub signed in under Accounts. If something is missing, nothing is pushed and the task says why.</p><p>Watching pull requests: Trace then looks at the pull request every 2 minutes. When its checks fail, the task's channel is told which ones, with a few lines of the failure, and asked to fix them and push; if the channel is not running, you are told instead. When the required checks pass, a review arrives, or the pull request is merged or closed, you get a notice. Each thing is said once, also after Trace restarts.</p><p>Cleaning up: once a task's pull request is merged, the task moves to Done, and the worktree it was started in is removed, but only when it has no changes, no ignored files apart from installed packages (node_modules, which can be installed again), no commits that are not on GitHub, and no channel working in it; otherwise it is kept and the task says why. Conversations are never deleted.</p><p>Checks after each turn: when an agent ends a turn that changed files, Trace runs the project's typecheck and test scripts in package.json, or cargo test, or go test, and shows the result on the channel. A project without such scripts is not checked.</p></HowThisWorks>
    </SettingsCard>
    {advanced && <WorktreeManager />}
  </>;
}

function DevicesSection() {
  const advanced = useAdvanced(); const syncKey = useSyncKey((state) => state.key); const folderId = useHubStore((state) => state.preferences.folderId);
  // The folder first, then the sync that uses it (until 1.65 the form saved both at once): the switch waits for a folder.
  const driveDirectory = useHubStore((state) => state.preferences.driveDirectory.trim()); const syncing = useHubStore((state) => Boolean(state.preferences.syncDevices));
  return <>
    <PhoneAccessCard /><OtherComputersCard /><AssistantsCard />
    <SettingsCard title="Google Drive folder" icon={Cloud} caption="Settings, rules, templates, custom agents and usage follow you through this folder. Running channels and recorded output stay on each computer.">
      <PrefFolder field="driveDirectory" label="Local Drive folder" hint="Trace mirrors handoff notes into a subfolder; Drive for desktop uploads them." placeholder={MAC ? '/Users/you/Library/CloudStorage/GoogleDrive-you/My Drive/Coding Hub' : 'G:\\My Drive\\Coding Hub'} />
      <PrefSwitch field="syncDevices" on={(value) => Boolean(value)} disabled={!driveDirectory && !syncing} label="Sync settings, rules, templates and usage between computers" hint={driveDirectory ? 'Uses this Drive folder. Turn it on with the same folder on each computer.' : 'Choose a Local Drive folder first.'} />
      {advanced && <FieldRow advanced label="Drive folder ID" hint="For reference only." wide mono value={folderId} commit={(text) => /^[A-Za-z0-9_-]{1,200}$/.test(text.trim()) ? { value: text.trim() } : { error: 'Use the ID in the folder’s Drive address: letters, digits, - and _.' }} onSave={(next) => savePreferences({ folderId: next as string }, 'Drive folder ID', String(next) || 'None')} />}
    </SettingsCard>
    {/* Its state, the other computers and any conflict, once sync is on: the switch is in the Google Drive folder card. */}
    <DeviceSyncCard key={syncKey} />
  </>;
}

/** Your own model rates: a row saves once the table is left with every row filled in; Remove saves at once. */
function PricingCard() {
  const saved = useHubStore((state) => state.preferences.prices); const catalogDate = useHubStore((state) => state.catalog.asOf); const save = useSave();
  const [rates, setRates] = useState<PriceRate[] | null>(null); const shown = rates ?? saved;
  const problem = (list: PriceRate[]) => list.some((rate) => !rate.model.trim()) ? 'Give each rate its model ID.' : list.some((rate) => rate.model.length > 120) ? 'A model ID is at most 120 characters.' : list.some((rate) => [rate.input, rate.output, rate.cacheRead, rate.cacheWrite].some((price) => !Number.isFinite(price) || price < 0 || price > 10000)) ? 'Prices are from 0 to 10,000 USD per million tokens.' : '';
  const commit = (list: PriceRate[]) => { const wrong = problem(list); if (wrong) { save.setError(wrong); return; } if (JSON.stringify(list) === JSON.stringify(saved)) { setRates(null); save.setError(''); return; } void save.run(async () => { await savePreferences({ prices: list }, 'Model pricing', `${list.length} ${list.length === 1 ? 'rate' : 'rates'}`); setRates((now) => now === list ? null : now); }); };
  const left = (event: FocusEvent<HTMLDivElement>) => { if (rates && !event.currentTarget.contains(event.relatedTarget as Node | null)) commit(rates); };
  return <SettingsCard wide advanced title="Model pricing" icon={Coins} caption={`Your own rates, in USD per million tokens. Without them, costs come from Anthropic's, OpenAI's and Google's published prices (checked ${catalogDate}). Estimates exclude discounts and billing adjustments.`}>
    <div className="tr-setting block" data-setting="Model pricing" onBlur={left}><PricingEditor rates={shown} onChange={(next) => { if (next.length < shown.length) { setRates(next); commit(next); } else setRates(next); }} />
      <span className="tr-setting-line"><span className="tr-saved" role="status">{save.saved && 'Saved'}</span></span>{save.note && <p className="tr-setting-note" role="status">{save.note}</p>}{save.error && <p className="error-message" role="alert">{save.error}</p>}</div>
  </SettingsCard>;
}
/** Quiet hours as the list of changes says them. */
export const quietWords = (quiet: QuietHours | null) => quiet ? `${quiet.from} to ${quiet.to}` : 'Off';
/**
 * Saves bots' quiet hours at once (bot-quiet-hours, kept in bots-extra.json: docs/bots.md, section 14) and lists the
 * change with an Undo that puts back what was there, as a preference's is.
 */
export async function saveQuietHours(next: QuietHours | null, before: QuietHours | null): Promise<QuietHours | null> {
  const data = await workbench<BotData>({ action: 'bot-quiet-hours', quiet: next });
  recordChange('Quiet hours for bots', quietWords(next), async () => { await workbench<BotData>({ action: 'bot-quiet-hours', quiet: before }); });
  return data.quiet ?? null;
}
/** Quiet hours for bots: a switch, then the two times, each saved when it is left. Read again when the bots change (an Undo). */
function QuietHoursRows() {
  const [quiet, setQuiet] = useState<QuietHours | null | undefined>(undefined); const [times, setTimes] = useState({ from: '', to: '' }); const save = useSave(); const id = useId();
  /** Webhook secrets kept in plain text, because this computer cannot encrypt them (docs/bots.md, section 5.3). */
  const [plain, setPlain] = useState(false);
  const show = (value: QuietHours | null) => { setQuiet(value); setTimes({ from: value?.from ?? '', to: value?.to ?? '' }); };
  useEffect(() => { const read = () => void workbench<BotData>({ action: 'bot-list' }).then((data) => { show(data.quiet ?? null); setPlain(data.plainSecrets === true); }, () => setQuiet(null)); read(); return window.codingHub?.onBotsChanged?.(read); }, []);
  const left = (field: 'from' | 'to') => {
    if (!quiet || save.busy || times[field] === quiet[field]) return;
    if (!CLOCK_TIME.test(times[field])) { save.setError('Choose a time such as 22:00.'); return; }
    const next = { ...quiet, [field]: times[field] }; if (next.from === next.to) { save.setError('Choose two different times.'); return; }
    void save.run(async () => show(await saveQuietHours(next, quiet)));
  };
  const field = (which: 'from' | 'to', label: string) => <input type="time" aria-label={label} value={times[which]} readOnly={save.busy} onChange={(e) => setTimes({ ...times, [which]: e.target.value })} onBlur={() => left(which)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); left(which); } }} />;
  return <>
    <SwitchRow label="Quiet hours for bots" checked={Boolean(quiet)} disabled={quiet === undefined} hint="Bots’ phone alerts wait and come as one when quiet hours end; their desktop notifications are left out."
      onChange={async (on) => show(await saveQuietHours(on ? { from: '22:00', to: '07:00', timezone: localZone() } : null, quiet ?? null))} />
    {quiet && <div className="tr-setting field" data-setting="Quiet from and to" data-applies="At once">
      <div className="tr-setting-text">
        <div className="tr-setting-line"><span className="tr-setting-name" id={id}>Quiet from and to</span><SavedNote shown={save.saved} /></div>
        <p className="tr-setting-hint">In {quiet.timezone}, past midnight too.</p>
        <div className="tr-setting-control" role="group" aria-labelledby={id}>{field('from', 'Quiet hours start')}<span className="tr-setting-unit">to</span>{field('to', 'Quiet hours end')}</div>
        {save.error && <p className="error-message" role="alert">{save.error}</p>}
      </div>
    </div>}
    {plain && <p className="ui-banner warning" role="status">This computer cannot encrypt saved secrets (no keychain or credential store is available), so bots’ webhook secrets are kept as plain text in Trace’s storage. They still work. Trace encrypts them once the system can.</p>}
  </>;
}
function AlertsSection() {
  const advanced = useAdvanced();
  return <>
    <SettingsCard title="Alerts" icon={Bell}><PrefSwitch field="alerts" label="Desktop notifications" hint="When a channel needs you or fails while Trace is not in front, or a limit gets close." /><QuietHoursRows /></SettingsCard>
    <SettingsCard title="Daily budget" icon={Coins} caption="Plan limits are Claude's and Codex's own session and weekly limits, as shown at the foot of the sidebar.">
      <PrefNumber field="dailyTokens" label="Daily token budget" min={1} max={1e12} whole empty="none" step={1000} unit="tokens" placeholder="For example 2000000" hint="New tokens today on all your computers. Leave empty for none." />
      <PrefNumber field="dailyCost" label="Daily cost budget in USD" min={0.01} max={1e6} empty="none" step={0.5} unit="USD" placeholder="For example 20" hint="Uses your model rates. Leave empty for none." />
      <PrefNumber field="limitWarning" label="Warn at this share of a budget or plan limit (%)" min={50} max={99} whole empty="unset" unit="%" placeholder="80" hint="Trace warns once at that share and again when it is reached. Leave empty for 80." />
    </SettingsCard>
    {advanced && <PricingCard />}
  </>;
}

function AppearanceSection() {
  const advanced = useAdvanced();
  return <>
    <AccessibilityControls />
    <SettingsCard title="What Trace shows" icon={Eye}>
      <PrefSwitch field="advancedTools" on={(value) => value === true} label="Show advanced tools" hint="Off, Trace shows only what you need day to day. On, it also shows AI coaching, verification profiles, shared rules, MCP servers, event hooks, engine and worktree details, model pricing and more settings." />
    </SettingsCard>
    <SettingsCard title="Terminal" icon={TerminalSquare}>
      <PrefNumber field="terminalFontSize" label="Terminal font size" min={10} max={22} whole unit="px" />
      <PrefSwitch field="terminalFontFit" label="Smaller on a laptop's screen" hint="Left at 13, terminals show at 12 on a laptop's screen, for more lines. Turn this off to keep 13." />
      {advanced && <PrefSwitch field="terminalWebGL" on={(value) => Boolean(value)} advanced restart applies="Applies when Trace restarts." label="Enable terminal WebGL acceleration" hint="Off (software rendering) is steadier." />}
    </SettingsCard>
  </>;
}

function StartingSection() {
  const runner = useHubStore((state) => state.preferences.backgroundRunner !== false);
  return <SettingsCard title="Starting and quitting" icon={Power}>
    <PrefSwitch field="closeToTray" label="Keep running when the window is closed" hint="Closing the window hides Trace in the tray (the menu bar on a Mac); channels keep going." />
    <PrefSwitch field="openAtLogin" label="Open Trace when you sign in" hint="Starts in the tray so your devices reach it after a restart. Set on each computer." />
    <PrefSwitch field="keepAwake" label="Keep this computer awake while it is plugged in" hint="So your phone, other computers and assistants can reach it. The screen still turns off. On battery, or with a laptop's lid closed, it sleeps as usual." />
    <PrefSwitch field="quitWarning" label="Ask before quitting while other devices use this computer" hint="Quitting cuts off your phones and other computers until Trace opens again here." />
    <PrefSwitch field="backgroundRunner" label="Keep channels running after Trace quits" hint="Terminal channels, in the installed app." applies="New channels use this." />
    {runner && <PrefSwitch field="chatsInRunner" on={(value) => value === true} applies="New chats use this." label="Keep chats running after Trace quits too" hint="New Claude Code and Codex chats, not Round Tables. Trace picks each one up where it is when it opens again." />}
    <PrefSwitch field="resumeOnStart" label="Start channels again when Trace opens" hint="Agents resume their saved conversations; shells start afresh, without the programs in them." />
    <HowThisWorks><p>While Trace is in the tray, channels, the phone and alerts keep going. Quit in the tray, or with the app menu on a Mac, stops them; with that setting off, closing the window stops every channel. Trace asks before quitting and offers to stay in the tray.</p><p>Terminal channels can run in a small background part of Trace, so quitting, closing by mistake, a crash or an update does not stop them: Trace picks them up, with their screens, when it opens. Stop them with each channel's Stop, or Stop all channels and quit in the tray. Chat channels still stop when Trace quits.</p></HowThisWorks>
  </SettingsCard>;
}

function AboutSection() { const runtime = useRuntimeBackup(); return <><UpdatesPanel /><RunningApplicationCard state={runtime} /><div className="workbench-page tr-wide"><Support /></div></>; }
function DataSection() { const runtime = useRuntimeBackup(); return <><LocalBackupCard state={runtime} /><LocalStorageCard /></>; }

/**
 * A section's cards (and the page a step below it, where it has one). `asked`: the panel a view's own name opened it for
 * (rules, connectors: G R, the command menu, a link), shown even while advanced tools are hidden.
 */
export function SectionContent({ section, page, asked = null }: { section: SettingsSectionId; page: string | null; asked?: 'rules' | 'connectors' | null }) {
  const advanced = useAdvanced();
  if (section === 'agents') return page?.startsWith('agent:') ? <AgentPage id={page.slice(6)} /> : <AgentsSection />;
  if (section === 'accounts') return <Embedded flat><Suspense fallback={<p className="ui-hint" role="status">Loading accounts…</p>}><AccountsPanel /></Suspense></Embedded>;
  if (section === 'memory') return <MemorySection page={page} asked={asked === 'rules'} />;
  // What each agent loads, as one grid (docs/design/proposals-tools-2026-12, option B). Trace's own plugins, event hooks
  // and VS Code are add-ons for Trace, not something the agents load: they are in Extend Trace (owner, 2026-12-12).
  if (section === 'tools') return <Embedded flat><ToolsPanel /></Embedded>;
  if (section === 'extend') return <><Embedded><TracePlugins /></Embedded><VSCodeCard />{advanced && <EventHooksCard />}</>;
  if (section === 'tasks') return <TasksSection />;
  if (section === 'devices') return <DevicesSection />;
  if (section === 'alerts') return <AlertsSection />;
  // Bots' Discord (docs/bots.md, section 18): one wide card, its steps then where it stands.
  if (section === 'discord') return <div className="tr-wide"><Suspense fallback={<p className="ui-hint" role="status">Loading Discord…</p>}><DiscordCard /></Suspense></div>;
  if (section === 'appearance') return <AppearanceSection />;
  if (section === 'starting') return <StartingSection />;
  if (section === 'about') return <AboutSection />;
  return <DataSection />;
}
