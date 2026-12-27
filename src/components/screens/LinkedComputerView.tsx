import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import GridLayout, { type Layout } from 'react-grid-layout';
import { arrangeLinked, loadPlaces, ROW_HEIGHT, savePlaces } from '../../state/linked-layout';
import { Bot, BookOpen, ChartColumn, CircleAlert, ClipboardList, Eye, GripVertical, History, LayoutGrid, LoaderCircle, MessagesSquare, Monitor, MonitorOff, MonitorPlay, OctagonPause, Play, RotateCcw, SlidersHorizontal, Settings2, Square, X, FolderGit2 } from 'lucide-react';
import type { ChannelControl, ChannelTranscript, ChatReplay, LinkedBots, LinkedComputer, LinkedPreview, RemoteChannel, RunContext } from '../../../shared/remote';
import type { ChatRequest } from '../../../shared/chat';
import { TranscriptView } from '../chat/TranscriptView';
import { linkedChatKey, RemoteChat, receiveReplay } from '../chat/RemoteChat';
import { openSimpleTable } from '../../runtime/remote-table';
import { linkedTerminal } from '../../runtime/linked-terminals';
import { workbench, workbenchAsk } from '../../runtime/workbench';
import type { RemoteTableOpen, RemoteTables } from '../../../shared/remote-tables';
import { useLinkedStore } from '../../state/linked-store';
import { useWorkspaceStore } from '../../state/workspace-store';
import { useSidebar } from '../../state/sidebar';
import { CHANNEL_STATES } from '../../state/channel-state';
import { remoteChannelState } from '../../../shared/channel-state';
import { LinkedChannelMenu } from '../shell/ChannelMenu';
import { LinkedScreen } from './LinkedScreen';
import { LinkedHistory } from './LinkedHistory';
import { LinkedBotTeamsView } from './LinkedBots';
import { LinkedProject } from './LinkedProject';
import { LinkedSettings } from './LinkedSettings';
import { LinkedUsage } from './LinkedUsage';
import { LinkedTasks } from './LinkedTasks';
import { LinkedMemory } from './LinkedMemory';
import { LinkedUndoLine } from '../UndoTurnLine';
import { LinkedComputerSettings } from './LinkedComputerSettings';
import { useTraceControls } from './LinkedTraceControls';
import { ENGINE_ICONS } from '../tile/engine-icons';

/**
 * Trace closed on that computer: its start service (Let my other computers start Trace here: Windows' screen service, a
 * Mac's LaunchAgent) starts it in the tray, and the link connects by itself. What went wrong, or what to do instead
 * (the setting off, a Trace there from 1.63.1 or before, asleep), is said beside the button.
 */
function OpenTraceThere({ computer }: { computer: LinkedComputer }) {
  const [busy, setBusy] = useState(false); const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  async function open() {
    setBusy(true); setNote(null);
    try { await workbench({ action: 'linked-open-trace', id: computer.id }); setNote({ text: `Starting Trace on ${computer.name}. It connects here by itself in a moment.`, error: false }); }
    catch (error) { setNote({ text: (error as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  return <>
    <button className="button primary" disabled={busy} title={`Start Trace on ${computer.name} in its tray (or menu bar)`} onClick={() => void open()}>{busy ? <LoaderCircle className="spin" aria-hidden="true" /> : <Play aria-hidden="true" />}Start Trace on {computer.name}</button>
    {note && <p className={note.error ? 'error-message' : 'muted'} role="status">{note.text}</p>}
  </>;
}

const ENGINE_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Agent', shell: 'Terminal' } as const;

/**
 * A chat channel on another computer: its conversation, written to and answered from here. Its recent events are read
 * once as it opens (and for each new run); after that they arrive with the computer's other events.
 */
function LinkedChat({ computer, channel, engine }: { computer: LinkedComputer; channel: RemoteChannel; engine: 'claude' | 'codex' | 'gemini' | 'custom' }) {
  const keyOf = linkedChatKey(computer.id);
  const send = (request: ChatRequest) => workbench<{ path?: string } | null>({ action: 'linked-chat', id: computer.id, request });
  /** Round Table from here, as the phone's (a simple Claude Code and Codex table; the seats and duties editor stays on that computer). */
  const openTable = () => openSimpleTable(channel, { channels: () => useLinkedStore.getState().computers.find((item) => item.id === computer.id)?.channels ?? [], add: async (other, like) => { await workbench({ action: 'linked-add', id: computer.id, engine: other, chat: true, like }); }, start: async (sessionId) => { await workbench({ action: 'linked-control', id: computer.id, sessionId, control: 'start' }); }, open: send });
  /** Its own tables, to choose from; an older Trace there still gets the simple table. */
  const tables = { read: async () => { const answer = await workbenchAsk<RemoteTables>({ action: 'linked-tables', id: computer.id, sessionId: channel.sessionId }); if (answer.ok) return answer.value; if (answer.error.code === 'LINK_OLD' && (engine === 'claude' || engine === 'codex')) return null; throw new Error(answer.error.message); }, open: async (open: RemoteTableOpen) => { await workbench({ action: 'linked-table-open', id: computer.id, open }); } };
  useEffect(() => { void workbench<ChatReplay>({ action: 'linked-chat-history', id: computer.id, sessionId: channel.sessionId }).then((replay) => receiveReplay(replay, keyOf)).catch(() => {}); }, [computer.id, channel.sessionId, channel.runId]);
  // A side chat's events come as any chat's there; what it had when this tab opened is read once.
  const side = channel.side ?? null;
  useEffect(() => { if (side) void workbench<ChatReplay>({ action: 'linked-chat-history', id: computer.id, sessionId: side.id }).then((replay) => receiveReplay(replay, keyOf)).catch(() => {}); }, [computer.id, side?.id, side?.runId]);
  // The whole conversation reads from the CLI's transcript there: a custom agent's chat has none.
  return <RemoteChat sessionId={channel.sessionId} runId={channel.runId} engine={engine} running={channel.running} keyOf={keyOf} className="linked-chat" send={send}
    {...(computer.connected ? { aside: async (open: boolean) => { await workbench({ action: 'linked-aside', id: computer.id, sessionId: channel.sessionId, open }); } } : {})} sides={{ can: channel.aside === true, side }}
    {...(engine === 'custom' ? { agentName: channel.agent?.name, agentId: channel.agent?.id } : { transcript: () => workbench<ChannelTranscript>({ action: 'linked-transcript', id: computer.id, sessionId: channel.sessionId }) })}
    {...(engine === 'claude' ? { context: () => workbench<RunContext>({ action: 'linked-run-context', id: computer.id, sessionId: channel.sessionId }) } : {})}
    {...((engine === 'claude' || engine === 'codex') && computer.connected ? { openTable } : {})} {...(computer.connected ? { tables } : {})} />;
}
/**
 * A picture of the app a channel there serves (a dev server it printed), as its phones show it. Taken by that computer when
 * asked; a channel with no app running there says so in that computer's words.
 */
export function LinkedPreviewPanel({ computer, channel, onClose }: { computer: LinkedComputer; channel: RemoteChannel; onClose: () => void }) {
  const [picture, setPicture] = useState<LinkedPreview | null>(null); const [error, setError] = useState('');
  const take = () => { setError(''); setPicture(null); void workbench<LinkedPreview>({ action: 'linked-preview', id: computer.id, sessionId: channel.sessionId }).then(setPicture).catch((reason: Error) => setError(reason.message)); };
  useEffect(take, [computer.id, channel.sessionId]);
  return <div className="session-config linked-preview" role="region" aria-label={`App of channel ${channel.channel} on ${computer.name}`}>
    {error && <p className="error-message" role="alert">{error}</p>}
    {!error && !picture && <p className="muted" role="status"><LoaderCircle size={13} className="spin" aria-hidden="true" /> Taking a picture of the app on {computer.name}…</p>}
    {picture && <><img src={picture.image} alt={`The app of channel ${channel.channel} on ${computer.name}`} />{picture.url && <p className="muted">{picture.url}</p>}</>}
    <div className="linked-settings-actions"><button className="button secondary small" onClick={take}>Take another</button><button className="button secondary small" onClick={onClose}>Done</button></div>
  </div>;
}
/** One channel on a linked computer: its live terminal at that CLI's size; start, stop, restart and interrupt; and its settings there. */
export function LinkedTile({ computer, channel }: { computer: LinkedComputer; channel: RemoteChannel }) {
  const container = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<ChannelControl | null>(null); const [error, setError] = useState(''); const [confirmClose, setConfirmClose] = useState(false); const [conversation, setConversation] = useState(false); const [settings, setSettings] = useState(false); const [preview, setPreview] = useState(false);
  useEffect(() => {
    if (!container.current || channel.chat) return;
    const entry = linkedTerminal(computer.id, channel.sessionId, channel.engine, channel);
    container.current.appendChild(entry.element);
    return () => { entry.element.remove(); };
  }, [computer.id, channel.sessionId]);
  // While the tile is shown, it asks for the channel at the tile's size; the other computer applies it while nobody
  // uses it there, and keeps its own size while someone does.
  useEffect(() => {
    const view = container.current; const runId = channel.runId; if (!view || channel.chat || !runId) return;
    const entry = linkedTerminal(computer.id, channel.sessionId, channel.engine, channel); let sent = ''; let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      const screen = entry.element.querySelector<HTMLElement>('.xterm-screen'); const { cols, rows } = entry.terminal;
      if (!screen?.offsetWidth || !screen.offsetHeight || !view.clientWidth || !view.clientHeight) return;
      // Less the terminal's own scrollbar, as xterm's fit add-on leaves room for it.
      const fit = { cols: Math.max(20, Math.min(300, Math.floor((view.clientWidth - 14) * cols / screen.offsetWidth))), rows: Math.max(6, Math.min(200, Math.floor(view.clientHeight * rows / screen.offsetHeight))) };
      if (`${fit.cols}x${fit.rows}` === sent) return; sent = `${fit.cols}x${fit.rows}`;
      void workbench({ action: 'linked-fit', id: computer.id, sessionId: channel.sessionId, runId, ...fit }).catch(() => {});
    };
    const observer = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(measure, 200); }); observer.observe(view);
    return () => { observer.disconnect(); clearTimeout(timer); void workbench({ action: 'linked-fit', id: computer.id, sessionId: channel.sessionId, runId }).catch(() => {}); };
  }, [computer.id, channel.sessionId, channel.runId]);
  // Typing needs the current run; a channel that has not drawn anything yet still takes input.
  useEffect(() => { if (channel.chat) return; const entry = linkedTerminal(computer.id, channel.sessionId, channel.engine, channel); if (channel.runId && !entry.runId) entry.runId = channel.runId; }, [channel.runId]);
  const control = async (action: ChannelControl) => {
    setBusy(action); setError('');
    try { await workbench({ action: 'linked-control', id: computer.id, sessionId: channel.sessionId, control: action }); }
    catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const interrupt = () => { if (channel.runId) void workbench({ action: 'linked-input', id: computer.id, sessionId: channel.sessionId, runId: channel.runId, data: '\x03' }).catch((e: Error) => setError(e.message)); };
  // A channel that stopped with an error there is Failed here too, with why (it read as Idle before 1.31.1).
  // Replied there shows here too; clicking, typing in or moving into this tile is looking at it, which clears it on every screen.
  // Ready and a plan at review are what that computer's own tile shows (1.72), read as a phone reads them.
  const state = remoteChannelState(channel);
  const told = useRef('');
  const look = () => { const key = `${channel.sessionId}:${channel.runId}`; if (!channel.done || told.current === key) return; told.current = key; void workbench({ action: 'linked-seen', id: computer.id, sessionId: channel.sessionId }).catch(() => { told.current = ''; }); };
  useEffect(() => { if (!channel.done) told.current = ''; }, [channel.done]);
  // Whose account it runs on there, coloured as on desktop tiles here (that computer numbers its own accounts).
  const tone = channel.account ? String(channel.account.tone % 4) : undefined; const EngineIcon = ENGINE_ICONS[channel.engine];
  return <article className={`session-tile tr-tile linked-tile ${channel.engine} state-${state}`} data-account={tone} onFocusCapture={look} onPointerDownCapture={look} onKeyDownCapture={look} aria-label={`${computer.name} channel ${channel.channel}: ${channel.title}${channel.account ? `, ${channel.account.name} account` : ''}`}>
    <header className="tile-header tr-tile-head">
      <span className="tile-drag-handle" title="Drag to move (only here)"><GripVertical size={14} aria-hidden="true" /></span>
      <span className={`ui-avatar small ${channel.engine}`} title={ENGINE_NAME[channel.engine]} aria-hidden="true"><EngineIcon /></span>
      {/* The engine's name stays in the badge for screen readers; the avatar shows it. */}
      <span className="tr-ch-badge" title={ENGINE_NAME[channel.engine]}>CH{channel.channel}<span className="tr-ch-engine">{ENGINE_NAME[channel.engine]}</span></span>
      <h2 className="tr-tile-name" title={channel.title}>{channel.title}</h2>
      {channel.account && <span className="tr-profile-chip account-profile-chip ui-badge" data-account={tone} title={`Claude account on ${computer.name}: ${channel.account.name}`}>{channel.account.name}</span>}
      <span className="tr-spacer" />
      {channel.running
        ? <>{!channel.chat && <button className="tr-detail-button icon" title="Interrupt (Ctrl+C)" aria-label={`Interrupt channel ${channel.channel} on ${computer.name}`} disabled={Boolean(busy)} onClick={interrupt}><OctagonPause size={13} aria-hidden="true" /></button>}
          <button className="tr-detail-button" disabled={Boolean(busy)} onClick={() => void control('restart')}><RotateCcw size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">{busy === 'restart' ? 'Restarting' : 'Restart'}</span></button>
          <button className="tr-detail-button stop" disabled={Boolean(busy)} onClick={() => void control('stop')}><Square size={12} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">{busy === 'stop' ? 'Stopping' : 'Stop'}</span></button></>
        : <button className="tr-action start" disabled={Boolean(busy)} onClick={() => void control('start')}><Play size={12} aria-hidden="true" /> {busy === 'start' ? 'Starting' : 'Start'}</button>}
      <button className={`tr-detail-button ${settings ? 'selected' : ''}`} title={`This channel's settings on ${computer.name}`} aria-label={`Settings of channel ${channel.channel} on ${computer.name}`} aria-expanded={settings} disabled={!computer.connected} onClick={() => setSettings(!settings)}><Settings2 size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Settings</span></button>
      {/* A chat has its own Whole conversation, inside it (RemoteChat): this button is the terminal's. */}
      {!channel.chat && channel.engine !== 'shell' && channel.engine !== 'gemini' && <button className={`tr-detail-button ${conversation ? 'selected' : ''}`} title="The whole conversation, including what was said before restarts" aria-pressed={conversation} aria-label={`Conversation of channel ${channel.channel} on ${computer.name}`} onClick={() => setConversation(!conversation)}><MessagesSquare size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Conversation</span></button>}
      {channel.running && channel.preview && <button className={`tr-detail-button ${preview ? 'selected' : ''}`} title={`The app this channel serves, as a picture from ${computer.name}`} aria-pressed={preview} aria-label={`App of channel ${channel.channel} on ${computer.name}`} disabled={!computer.connected} onClick={() => setPreview(!preview)}><Eye size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">App</span></button>}
      {confirmClose
        ? <span className="linked-close-confirm" role="group" aria-label={`Close channel ${channel.channel} on ${computer.name}?`}><span className="tr-detail-label">{channel.running ? 'Stop and close?' : 'Close?'}</span>
          <button className="tr-detail-button stop" disabled={Boolean(busy)} onClick={() => { setConfirmClose(false); void control('close'); }}><span className="tr-detail-label">{busy === 'close' ? 'Closing' : 'Close'}</span></button>
          <button className="tr-detail-button" disabled={Boolean(busy)} onClick={() => setConfirmClose(false)}><span className="tr-detail-label">Keep</span></button></span>
        : <button className="tr-detail-button icon" title={`Close this channel on ${computer.name}`} aria-label={`Close channel ${channel.channel} on ${computer.name}`} disabled={Boolean(busy)} onClick={() => setConfirmClose(true)}><X size={13} aria-hidden="true" /></button>}
      <span className="tr-state-chip ui-badge" role="status"><i className="dot" aria-hidden="true" />{CHANNEL_STATES[state].word}</span>
    </header>
    {settings && computer.connected && <LinkedSettings computer={computer} channel={channel} onDone={() => setSettings(false)} />}
    {preview && computer.connected && <LinkedPreviewPanel computer={computer} channel={channel} onClose={() => setPreview(false)} />}
    {channel.attention && <div className="session-attention" role="alert"><span aria-hidden="true">◆</span><span>{channel.attention}</span></div>}
    {state === 'failed' && <div className="session-error failure" role="alert"><CircleAlert size={14} aria-hidden="true" /><span>{channel.failed}</span></div>}
    {error && <div className="session-error" role="alert"><span>{error}</span></div>}
    {channel.engine !== 'shell' && <LinkedUndoLine computer={computer} channel={channel} />}
    {channel.chat && channel.engine !== 'shell'
      ? <LinkedChat computer={computer} channel={channel} engine={channel.engine} />
      : <div className="terminal-frame linked-frame"><div ref={container} className="terminal-viewport linked-viewport" role="region" aria-label={`${ENGINE_NAME[channel.engine]} terminal on ${computer.name}`} />
        {conversation && <div className="transcript-overlay"><TranscriptView agent={ENGINE_NAME[channel.engine]} where={computer.name} load={() => workbench<ChannelTranscript>({ action: 'linked-transcript', id: computer.id, sessionId: channel.sessionId })} /></div>}</div>}
  </article>;
}

/**
 * That computer's bots' chats (docs/bots.md, section 24). Trace there runs each bot's chat on its Bots page, so it is no
 * channel and this tab has no tile for it: the tab says which run now and where to read and answer them, and draws none.
 * Nothing is said of a computer with no bots, or one whose Trace cannot say.
 */
export function LinkedBotChatsLine({ name, bots }: { name: string; bots: LinkedBots | null }) {
  if (!bots?.bots) return null;
  const said = (chat: LinkedBots['running'][number]) => chat.waiting ? <> needs you (“{chat.waiting}”)</> : chat.busy ? ' is replying' : ' is ready';
  return <p className="linked-bot-chats" role="status"><Bot size={14} aria-hidden="true" /><span>
    {bots.running.length > 0 && <>{bots.running.length === 1 ? 'A bot’s chat is' : `${bots.running.length} bots’ chats are`} running on {name}: {bots.running.map((chat, index) => <span key={chat.botId}>{index > 0 ? '; ' : ''}<strong>{chat.name}{chat.team ? ` (${chat.team})` : ''}</strong>{said(chat)}</span>)}. </>}
    Bots’ chats are not channels, so this tab has no tile for them: open one from Bots.</span></p>;
}
function LinkedBotChats({ computer }: { computer: LinkedComputer }) {
  const bots = useLinkedStore((state) => state.bots[computer.id]);
  return <LinkedBotChatsLine name={computer.name} bots={computer.connected && bots || null} />;
}
type Panel = 'screen' | 'history' | 'bots' | 'project' | 'usage' | 'tasks' | 'memory' | 'settings';
/** The header's tabs after Channels: each opens one view of that computer. Bots come first, then its work, its figures and its settings. */
const PANELS: { view: Panel; label: string; icon: typeof Bot; title: (name: string) => string }[] = [
  { view: 'bots', label: 'Bots', icon: Bot, title: (name) => `${name}'s bots and their team rooms` },
  // Its projects: changes, history, files, Ship, checks and backups; what it would ask in a pop-up is asked here (docs/reference.md).
  { view: 'project', label: 'Project', icon: FolderGit2, title: (name) => `${name}'s projects: changes, history, files, Ship, checks and backups` }, { view: 'tasks', label: 'Tasks', icon: ClipboardList, title: (name) => `${name}'s tasks board` },
  { view: 'memory', label: 'Memory', icon: BookOpen, title: (name) => `${name}'s handoff notes, and leave one` }, { view: 'history', label: 'History', icon: History, title: (name) => `${name}'s Claude Code, Codex and Gemini conversations, to resume there` },
  { view: 'usage', label: 'Usage', icon: ChartColumn, title: (name) => `${name}'s usage today and its plan limits` }, { view: 'settings', label: 'Settings', icon: SlidersHorizontal, title: (name) => `${name}'s everyday settings` },
  { view: 'screen', label: 'Screen', icon: MonitorPlay, title: (name) => `Show and control ${name}'s screen (macOS Screen Sharing)` }];
/** The channels running on one linked computer, live. */
export function LinkedComputerView() {
  const computerId = useWorkspaceStore((state) => state.computerId);
  const computer = useLinkedStore((state) => state.computers.find((item) => item.id === computerId));
  const addError = useLinkedStore((state) => state.addError);
  // The tab shows its channels, or one view of that computer at a time: its screen, its conversations (History), its bots and
  // their team rooms, its usage, tasks, memory or everyday settings. Each is kept for the computer it was opened on.
  const [panel, setPanel] = useState<{ id: string; view: Panel } | null>(null); const view = computer && panel?.id === computer.id ? panel.view : null;
  const show = (next: Panel | null) => setPanel(computer && next ? { id: computer.id, view: next } : null);
  // Asked for one of its channels or bots (Needs you, a notification): that view, whichever was open. The grid, or the list of bots, shows which.
  const wanted = useLinkedStore((state) => state.wanted); const asked = Boolean(wanted && wanted.id === computer?.id);
  useEffect(() => { if (!asked || !wanted) return; setPanel(wanted.botId ? { id: wanted.id, view: 'bots' } : null); if (!wanted.sessionId && !wanted.botId) useLinkedStore.setState({ wanted: null }); }, [asked, wanted]);
  // Its screen takes the window's whole width: beside the sidebar it was a fifth smaller.
  const screen = view === 'screen'; useEffect(() => { if (!screen) return; useSidebar.setState({ whole: true, drawer: false }); return () => useSidebar.setState({ whole: false, drawer: false }); }, [screen]);
  // Channels marked finished in that computer's sidebar are put away here too.
  const [listed, setListed] = useState(false); const open = computer?.channels.filter((channel) => !channel.finished) ?? []; const finished = computer?.channels.filter((channel) => channel.finished) ?? [];
  // One of them asked for (the sidebar lists them too): they are shown, so the grid finds it.
  const put = asked && finished.some((channel) => channel.sessionId === wanted?.sessionId); useEffect(() => { if (put) setListed(true); }, [put]);
  // Every channel's current screen, whenever the tab opens, reconnects, or a channel starts a new run.
  const runs = computer?.channels.map((channel) => `${channel.sessionId}:${channel.runId}`).join() ?? '';
  useEffect(() => { if (computer?.connected) void workbench({ action: 'linked-watch', id: computer.id }).catch(() => {}); }, [computer?.id, computer?.connected, runs]);
  // Leaving the tab stops the other computer's live output reaching this window (phones still get it).
  useEffect(() => { const id = computer?.id; return () => { useLinkedStore.setState({ addError: '' }); if (id) void workbench({ action: 'linked-unwatch', id }).catch(() => {}); }; }, [computer?.id]);
  // Restart and Update in the header, and what they did under it.
  const trace = useTraceControls(computer);
  if (!computer) return <section className="linked-computer"><div className="ui-empty linked-empty"><MonitorOff aria-hidden="true" /><h2>That computer is no longer linked</h2><p>Open Settings → Other computers.</p></div></section>;
  return <section className="linked-computer" aria-labelledby="linked-computer-title">
    <header className="linked-computer-head"><h1 id="linked-computer-title"><Monitor size={16} aria-hidden="true" />{computer.name}</h1>
      <span className={`linked-computer-status ${!computer.connected && computer.error ? 'off' : ''}`}>{computer.connected ? `${open.length} ${open.length === 1 ? 'channel' : 'channels'}` : computer.error ?? 'Connecting…'}</span>
      <span className="tr-spacer" />
      {trace.buttons}
      <LinkedChannelMenu computer={computer} /></header>
    <nav className="linked-views" aria-label={`${computer.name}'s views`}>
      <button aria-current={view === null ? 'page' : undefined} title={`${computer.name}'s channels, live`} onClick={() => show(null)}><LayoutGrid aria-hidden="true" />Channels</button>
      {/* Not connected, only its screen can open: its own screen-sharing server answers even while Trace there is closed. */}
      {PANELS.map(({ view: id, label, icon: Icon, title }) => <button key={id} aria-current={view === id ? 'page' : undefined} disabled={!computer.connected && id !== 'screen' && view !== id} title={title(computer.name)} onClick={() => show(id)}><Icon aria-hidden="true" />{label}</button>)}</nav>
    {trace.line}
    {addError && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{addError}</span><button className="icon-button small" aria-label="Dismiss this notice" onClick={() => useLinkedStore.setState({ addError: '' })}><X  aria-hidden="true" /></button></div>}
    {view === 'screen' ? <LinkedScreen key={computer.id} computer={computer} onClose={() => setPanel(null)} /> : view === 'history' ? <LinkedHistory key={computer.id} computer={computer} onChannels={() => setPanel(null)} /> : view === 'project' ? <LinkedProject key={computer.id} computer={computer} /> : view === 'bots' ? <LinkedBotTeamsView key={computer.id} computer={computer} />
      : view === 'usage' ? <LinkedUsage key={computer.id} computer={computer} /> : view === 'tasks' ? <LinkedTasks key={computer.id} computer={computer} /> : view === 'memory' ? <LinkedMemory key={computer.id} computer={computer} /> : view === 'settings' ? <LinkedComputerSettings key={computer.id} computer={computer} /> : <>
      <LinkedBotChats key={computer.id} computer={computer} />
      {computer.connected && !open.length && !(listed && finished.length) && <div className="ui-empty linked-empty"><Monitor aria-hidden="true" /><h2>No {finished.length ? 'open ' : ''}channels on {computer.name}</h2><p>Add one with Channel, at the top right.</p></div>}
      {/* Not connected and no reason yet: still connecting, which is not a failure. */}
      {!computer.connected && !computer.error && computer.linked && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h2>Connecting to {computer.name}…</h2></div>}
      {/* Its screen-sharing server answers even while Trace there is closed, so the screen is the one action offered. */}
      {!computer.connected && (computer.error || !computer.linked) && <div className="ui-empty linked-empty danger"><MonitorOff aria-hidden="true" />{/* h2: the page's heading is the h1 above (audit F15). An old Trace there answered, so it is not "not reachable" (audit F11). */}{computer.old ? <><h2>{computer.name} needs a newer Trace</h2><p>Trace there answered but is too old to show its channels here. Install the latest Trace on {computer.name}; its screen still answers, so Screen below can do it from here.</p></> : <><h2>{computer.name} is not reachable; Trace keeps trying</h2><p>Check that it is on, with Trace open and Tailscale connected.</p></>}
        {computer.linked && <OpenTraceThere computer={computer} />}
        {/* The header's Screen does the same; this one is named apart so each name stays unique. */}<button className="button secondary" aria-label={`Screen of ${computer.name}`} title={`If Trace has closed on ${computer.name}, its screen still answers`} onClick={() => setPanel({ id: computer.id, view: 'screen' })}><MonitorPlay aria-hidden="true" />Screen</button></div>}
      {(open.length > 0 || listed && finished.length > 0) && <LinkedGrid computer={computer} channels={listed ? [...open, ...finished] : open} />}
      {finished.length > 0 && <button type="button" className="quiet-button linked-finished" aria-expanded={listed} onClick={() => setListed(!listed)}>{listed ? 'Hide finished' : `${finished.length} finished`}</button>}</>}
  </section>;
}

/** The other computer's channels as tiles that move and resize like this computer's own, by their header grip and corner. */
function LinkedGrid({ computer, channels }: { computer: LinkedComputer; channels: RemoteChannel[] }) {
  const container = useRef<HTMLDivElement>(null); const [width, setWidth] = useState(0);
  const [saved, setSaved] = useState(() => loadPlaces(computer.id));
  useEffect(() => setSaved(loadPlaces(computer.id)), [computer.id]);
  useLayoutEffect(() => {
    const element = container.current; if (!element) return;
    const measure = () => setWidth(element.clientWidth); measure();
    const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
  }, []);
  const ids = channels.map((channel) => channel.sessionId); const wanted = useLinkedStore((state) => state.wanted);
  // Its tile once it is laid out: in view, with the focus, so the next key goes to it. One marked finished is not listed yet: waited for.
  const waits = Boolean(wanted?.sessionId) && !ids.includes(wanted!.sessionId!) && computer.channels.some((channel) => channel.sessionId === wanted!.sessionId);
  useEffect(() => {
    if (!width || wanted?.id !== computer.id || wanted.botId || waits) return; useLinkedStore.setState({ wanted: null });
    const tile = [...container.current?.querySelectorAll<HTMLElement>('[data-linked]') ?? []].find((item) => item.dataset.linked === wanted.sessionId); tile?.scrollIntoView({ block: 'nearest' }); tile?.focus({ preventScroll: true });
  }, [wanted, width, computer.id, waits]);
  const layout = arrangeLinked(ids, saved);
  const change = (next: Layout[]) => {
    const places = Object.fromEntries(next.filter((tile) => ids.includes(tile.i)).map(({ i, x, y, w, h }) => [i, { x, y, w, h }]));
    if (JSON.stringify(places) === JSON.stringify(Object.fromEntries(layout.map(({ i, x, y, w, h }) => [i, { x, y, w, h }])))) return;
    setSaved(places); savePlaces(computer.id, places);
  };
  return <div ref={container} className="linked-grid">
    {width > 0 && <GridLayout className="session-grid" width={width} cols={12} rowHeight={ROW_HEIGHT} margin={[8, 8]} containerPadding={[0, 0]} layout={layout}
      draggableHandle=".tile-drag-handle" draggableCancel="button,input,select,.terminal-viewport" compactType="vertical" resizeHandles={['se']} onLayoutChange={change}>
      {channels.map((channel) => <div key={channel.sessionId} data-linked={channel.sessionId} tabIndex={-1}><LinkedTile computer={computer} channel={channel} /></div>)}
    </GridLayout>}
  </div>;
}
