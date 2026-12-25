import { useShallow } from 'zustand/react/shallow';
import { SessionPreferences } from './SessionPreferences';
import { StartStepSettings } from './StartStepSettings';
import { AutoCheckLine } from './AutoCheckLine';
import { UndoTurnLine } from './UndoTurnLine';
import { useUndoStore } from '../state/undo-store';
import { budgetAlerts } from '../../shared/productivity';
import { SETUP_NOTE_LABEL } from '../../shared/project-tools';
import { isCoachingChannel, peekCoachingPrompt, takeCoachingPrompt } from '../runtime/coaching';
import { memo, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, lazy, Suspense } from 'react';
import { FileDiff, CircleCheck, Folder, FolderOpen, GripVertical, OctagonPause, CircleAlert, TriangleAlert, LoaderCircle, Play, Square, Ellipsis, RotateCcw, Settings2, Copy, Maximize2, Minimize2, MessagesSquare, X, ClipboardList, ChevronDown, Undo2, AppWindow, Info, ArrowLeft, ArrowRight } from 'lucide-react';
import { accountLabel, useAccountStore, refreshClaudeProfiles } from '../state/account-store';
import type { CLIEngine, Session } from '../../shared/types';
import { engineOffered, engineOffNote } from '../../shared/engine-use';
import { hermesTerminalNote, isHermesConfig } from '../../shared/hermes';
import { useEngineUse } from '../state/engine-use';
import { freshInput, type UsageRecord } from '../../shared/hub';
import { channelsOf, hiddenSeats, tilePlace, useWorkspaceStore } from '../state/workspace-store';
import { openChannel, showAdded, showGrid, useSidebar } from '../state/sidebar';
import { finishChannel } from '../runtime/finish-channel';
import { WorktreeControls } from './WorktreeControls';
import { CloudTerminalControl } from './CloudTerminalControl';
import { EngineControls } from './EngineControls';
import { TerminalViewport } from './TerminalViewport';
import { channelDirectory, useChannelName } from '../state/channel-names';
import { chatModelLabel, DEFAULT_MODEL, effortLabel, modelLabel } from '../../shared/model-name';
import { TranscriptView } from './chat/TranscriptView';
import { workbench } from '../runtime/workbench';
import type { ChannelTranscript } from '../../shared/remote';
import { chatFailed, chatSent, useChatStore } from '../state/chat-store';
import { tableRequest } from '../runtime/round-table';
import { PastedImages } from './PastedImages';
import { closeChannel, startSession, stopSession } from '../runtime/use-native-host';
import { focusTerminal, submitTerminal, writeTerminal } from '../runtime/terminals';
import { useHubStore, dollars } from '../state/hub-store';
import { HANDOFF_DETAIL, HANDOFF_LABEL, handoffPhase, handoffShown, useHandoffStore } from '../state/handoff-store';
import { CHANNEL_STATES, channelState, channelTokensToday, chatTurnOf, limitRatio, usageFor } from '../state/channel-state';
import { ScopeStrip } from './tile/ScopeStrip';
import { EngineAvatar } from './tile/EngineAvatar';
import { useAgentLook } from '../state/agent-store';
import { dismissTerminalNote, useTerminalNotes } from '../state/terminal-mentions';
import { TaskStrip } from './tile/TaskStrip';
import { errorLines, errorText, setupTarget, setupView as setupPage, SETUP_TARGETS, useErrorStrip } from './tile/error-strip';
import { useTerminalRow } from './tile/terminal-row';
import { newTaskFor } from '../state/task-store';
import { compact } from './shell/StatusBar';
import { MAX_CHANNELS } from '../../shared/schemas';
import { isAgentConfig, isChatEngineConfig, isChatRun } from '../../shared/types';
import { closeAsks, ConfirmStep } from './ConfirmStep';
import { openPreview, usePreviewStore } from '../state/preview-store';
import { previewLabel } from '../../shared/app-preview';
import { useChannel } from '../state/last-channel';
import { sendPreparedTask } from '../runtime/scheduled-run';
import { showsWelcome } from './tile/welcome';

/** What "tok" counts, and the cache traffic it leaves out. */
const tokenDetail = (usage: UsageRecord) => `New tokens this run: ${freshInput(usage).toLocaleString()} input${usage.engine === 'claude' && usage.cacheWrite ? ` (including ${usage.cacheWrite.toLocaleString()} written to the cache)` : ''} + ${usage.output.toLocaleString()} output. Not counted: ${usage.cached.toLocaleString()} cache reads.`;
const folderName = (directory: string) => directory.split(/[\\/]/).filter(Boolean).at(-1) || directory;

/** One channel: header, a controls row its button opens, notices, the terminal and the footer (docs/design/midnight/README.md, section 5). */
/** A chat's view, fetched when a chat channel is first drawn: it and its Round Table setup were in the start-up bundle (audit 1.72 A11). */
const ChatView = lazy(() => import('./chat/ChatView').then((module) => ({ default: module.ChatView })));

/** The hidden sentence (App.tsx) a tile is described by: Enter goes in, Tab goes on, F6 moves between parts. */
export const CHANNEL_KEYS_ID = 'channel-keys';
const FINISH_TITLE = 'Stop it and move it out of the way. A new message brings it back.';

export const SessionTile = memo(function SessionTile({ session, index }: { session: Session; index: number }) {
  const profiles = useAccountStore((s) => s.profiles);
  useEffect(() => { if (session.config.engine !== 'shell') void refreshClaudeProfiles(); }, [session.config.engine]);
  const profileId = session.config.engine !== 'shell' ? session.config.accountProfileId : undefined;
  // Whose account the channel runs on, named and coloured: its profile, or the account the default sign-in is.
  const labels = useAccountStore((s) => s.labels);
  const account = (session.docker && session.status === 'running') || (session.config.engine !== 'claude' && !profileId) ? null : accountLabel(labels, profileId) ?? (profileId ? { name: profiles.find((p) => p.id === profileId)?.name ?? 'Saved profile', tone: -1 } : null);
  const tone = account && account.tone >= 0 ? String(account.tone % 4) : undefined;
  const { name, topic } = useChannelName(session);
  const [coachingSent, setCoachingSent] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  /** The controls row, opened and closed by its button in the header. */
  const [detailPinned, setDetailPinned] = useState(false);
  const [conversation, setConversation] = useState(false);
  const [stopping, setStopping] = useState(false);
  /** Close on a running channel asks first: it stops the agent mid-task, and the tile cannot be brought back. */
  const [confirmClose, setConfirmClose] = useState(false);
  /** Mark finished asks first only where it would cut something short: a turn under way, or a program in a terminal. */
  const [confirmFinish, setConfirmFinish] = useState(false);
  const usage = useHubStore((s) => usageFor(session, s.usage));
  // A Round Table is one channel running several agents: its tokens are every agent's, as in the status bar.
  const atTable = useWorkspaceStore((s) => hiddenSeats(s.sessions, session.id).length > 0);
  const today = { tokens: useHubStore((s) => channelTokensToday(useWorkspaceStore.getState().sessions, session.id, s.usage)) };
  /** Whether anything is recorded for this channel: a Gemini CLI channel has nothing until its conversation's first request is read. */
  const measured = useHubStore((s) => s.usage.some((record) => record.sessionId === session.id));
  const usageModel = session.status === 'running' && usage?.model && usage.model !== 'CLI default' ? usage.model : null;
  // Before a run's first reply, the model this channel last used (a resumed or restarted channel usually keeps it).
  const lastModel = useHubStore((s) => { let found: { model: string; timestamp: string } | null = null; for (const record of s.usage) if (record.sessionId === session.id && record.model && record.model !== 'CLI default' && (!found || record.timestamp > found.timestamp)) found = record; return found?.model ?? null; });
  const alerts = budgetAlerts(session.budget, usage);
  /** The app this channel's run printed the address of (1.39.0): Preview opens it beside the channels. */
  const offer = usePreviewStore((s) => s.offers[session.id]); const preview = session.status === 'running' ? offer : undefined;
  const { engines, rootDirectory, focusedSessionId, addSession, updateConfig, updateBinding, setView } = useWorkspaceStore(useShallow((s) => ({ engines: s.engines, rootDirectory: s.rootDirectory, focusedSessionId: s.focusedSessionId, addSession: s.addSession, updateConfig: s.updateConfig, updateBinding: s.updateBinding, setView: s.setView })));
  const cwd = channelDirectory(session, rootDirectory);
  const engine = session.config.engine;
  // Its engine switched off in Settings → Agents: the channel keeps working until it is closed, and says so; no copy is offered.
  const use = useEngineUse(); const switchedOff = !engineOffered(use, engine);
  const claude = engine === 'claude';
  const shell = engine === 'shell';
  // A custom agent (docs/custom-agents.md) goes by its own name and colour.
  const agentId = session.config.engine === 'custom' ? session.config.agentId : ''; const look = useAgentLook(agentId); const custom = engine === 'custom';
  // Hermes Agent (docs/hermes.md): its tokens count like a built-in engine's; its terminal cannot ask before edits, which the tile says.
  const hermes = isHermesConfig(session.config); const hermesNote = hermes && session.config.engine === 'custom' && !session.config.chat ? hermesTerminalNote(session.config.permissions) : null;
  // A line sent in this terminal that starts with an @name a chat would seat (state/terminal-mentions.ts).
  const mentionNote = useTerminalNotes((notes) => notes[session.id] ?? null);
  // Claude Code or Codex: usage, context, tasks and coaching. Terminal channels have none of these.
  /** Tasks and live coaching read Claude Code's and Codex's transcripts only; Gemini's tasks are read from its screen. */
  const tasked = isChatEngineConfig(session.config);
  // A Gemini chat too (one that leads a Round Table, from 1.39).
  const chat = isChatRun(session.config);
  // A chat channel's input is its conversation: prompts go in as messages, interruptions through the chat.
  const chatRun = () => session.runId && window.codingHub ? { codingHub: window.codingHub, runId: session.runId } : null;
  const sendPrompt = async (text: string) => { if (!chat) return submitTerminal(session.id, text); const run = chatRun(); if (!run) return false; const sent = chatSent(session.id, text, []); /* Shown at once and marked busy, as when typed in the chat; refused, it leaves the thread (it stays to send again). */ const result = await run.codingHub.chat({ action: 'send', sessionId: session.id, runId: run.runId, text, images: [] }).catch(() => null); if (!result?.ok) chatFailed(session.id, result && !result.ok ? result.error.message : 'The message could not be sent.', true, sent); return Boolean(result?.ok); };
  // A chat leading a Round Table stops the discussion quietly, as the table bar's Stop does; a plain interrupt would end it with a notice.
  const leadsTable = useChatStore((s) => Boolean(s.threads[session.id]?.table));
  const interrupt = () => { if (!chat) { void writeTerminal(session.id, '\x03'); return; } if (leadsTable) { void tableRequest(session.id, { action: 'table-stop' }).then((failure) => { if (failure) chatFailed(session.id, failure, false); }); return; } const run = chatRun(); if (run) void run.codingHub.chat({ action: 'interrupt', sessionId: session.id, runId: run.runId }).catch(() => null).then((result) => { if (!result?.ok) chatFailed(session.id, result?.error.message ?? 'Trace could not stop the reply.', false); }); };
  const engineName = atTable ? 'Round Table' : chat ? (claude ? 'Claude chat' : engine === 'gemini' ? 'Gemini chat' : custom ? `${look.name} chat` : 'Codex chat') : claude ? 'Claude Code' : shell ? 'Terminal' : engine === 'gemini' ? 'Gemini' : custom ? look.name : 'Codex CLI';
  const resumeId = !isAgentConfig(session.config) ? undefined : session.config.resumeId;
  const model = !isAgentConfig(session.config) ? '' : session.config.model;
  const [liveModel, liveEffort] = useChatStore(useShallow((s) => {
    const thread = s.threads[session.id];
    return chat && session.status === 'running' && session.runId && thread?.runId === session.runId ? [thread.model, thread.effort] : [null, null];
  }));
  const reportedModel = liveModel || usageModel;
  const chosenEffort = session.config.engine === 'codex' ? session.config.reasoningEffort : session.config.engine === 'claude' ? session.config.effort : null;
  const knownEffort = liveEffort || effortLabel(chosenEffort);
  const effort = knownEffort || (liveModel && (engine === 'claude' || engine === 'codex') ? 'Default' : '');
  const shownModel = reportedModel || model || lastModel || '';
  const headerModel = session.docker && session.status === 'running' ? 'Docker sandbox' : session.cloud && session.status === 'running' ? 'Cloud terminal' : chat || knownEffort ? chatModelLabel(shownModel, effort, engine === 'gemini') : modelLabel(shownModel) || DEFAULT_MODEL;
  const channel = index + 1;
  // The setup page the error names, if it names one: a plain failure has Retry and Open log in the header.
  const setupView = session.error ? setupTarget(session.error, Boolean(cwd)) : null;
  // Closed, the error strip shows three lines and never scrolls; Show all opens the whole text (tile/error-strip.ts).
  const strip = useErrorStrip(session.error); const closedError = errorLines(session.error ?? '');
  // One terminal line's height, for what lies over the terminal's top (tile.css, --term-cover).
  const tile = useRef<HTMLElement>(null); useTerminalRow(tile, session.id, !chat);
  const busy = session.status === 'running' || session.status === 'starting';
  /** Undo last turn cannot keep copies here (not a Git folder): the controls row says why. */
  const undoUnavailable = useUndoStore((s) => { const status = s.bySession[session.id]; return status && !status.available ? status.reason ?? 'Undo last turn is unavailable here.' : null; });
  // A Round Table's hidden seat waiting on an approval holds this tile: its card is in this thread.
  const seatWaiting = useWorkspaceStore((s) => hiddenSeats(s.sessions, session.id).some((seat) => seat.status === 'running' && seat.attention));
  // Counts, not the list: a change to another channel then does not draw this tile again.
  // Its place among the tiles, for Move earlier and Move later (only the two numbers: a drag elsewhere does not re-render every tile).
  const placeAt = useWorkspaceStore((s) => tilePlace(s.tiles, session.id).at); const placeCount = useWorkspaceStore((s) => s.tiles.length);
  const sessionCount = useWorkspaceStore((s) => s.sessions.length); const channelCount = useWorkspaceStore((s) => channelsOf(s.sessions).length);
  // A chat's turn (its reply, or its Round Table's round, under way or not), so the word follows the conversation.
  const chatTurn = useChatStore((s) => chatTurnOf(session, useWorkspaceStore.getState().sessions, s.threads));
  const state = session.status === 'running' && seatWaiting ? 'waiting' as const : channelState(session, usage, chatTurn); const meta = CHANNEL_STATES[state];
  // Near its limit: what Trace is doing about the handoff, or (where it cannot ask) the person's button to write one. A
  // hidden seat near its limit shows here too, while the lead itself works (Trace asks a seat on its own, from 1.47).
  const limitSeatId = useHubStore((s) => state === 'working' || state === 'ready' ? hiddenSeats(useWorkspaceStore.getState().sessions, session.id).find((seat) => channelState(seat, usageFor(seat, s.usage)) === 'limit')?.id ?? null : null);
  const handing = state === 'limit' ? session : limitSeatId ? useWorkspaceStore.getState().sessions.find((item) => item.id === limitSeatId) ?? null : null;
  const handoff = useHandoffStore((s) => handing ? handoffPhase(s.bySession, handing) : undefined);
  // Its own last compaction, also once it is back under the limit (where `handing` is null).
  const compacted = useHandoffStore((s) => { const phase = handoffPhase(s.bySession, session); return phase === 'compacted' || phase === 'earlier'; }); const automaticMemory = useHubStore((s) => s.preferences.automaticMemory);
  const shown = handing ? handoffShown(handing, useWorkspaceStore.getState().sessions, handing === session ? usage : usageFor(handing, useHubStore.getState().usage), { automaticMemory }, handoff, leadsTable) : 'manual';
  const handoffTitle = handing ? `${handing === session ? '' : 'A seat at this Round Table is near the end of its context. '}${shown === 'manual' ? 'Write a handoff in Shared memory before the context runs out.' : `${HANDOFF_DETAIL[shown]} Opens Shared memory.`}` : '';
  const context = usage?.context && usage.context.limit > 0 ? usage.context : null;
  // Claude reports the tokens in context but not its window, so only the amount can be shown.
  const contextUsed = !context && usage?.context && usage.context.used > 0 ? usage.context.used : null;
  // The bar and ctx readout show the context window when the CLI reports one; the budget fills the bar only otherwise.
  // The channel state still uses the larger of the two (limitRatio).
  const contextRatio = context ? context.used / context.limit : null;
  const barRatio = contextRatio ?? (session.budget ? limitRatio(session, usage) : null);
  async function stop() {
    setStopping(true);
    try { return await stopSession(session.id); } finally { setStopping(false); }
  }
  async function close() {
    // A Round Table's hidden seats are stopped and closed with it.
    setStopping(true);
    try { await closeChannel(session.id); } finally { setStopping(false); }
  }
  const start = () => void startSession(session.id);
  // One channel fills the window: what it changed, and putting it away, are in its header rather than behind the controls.
  const large = focusedSessionId === session.id; const marked = useSidebar((s) => s.finished.includes(session.id)); const changesOpen = useSidebar((s) => s.changes);
  const finish = () => { setConfirmFinish(false); setStopping(true); void finishChannel(session.id, topic ?? name).finally(() => setStopping(false)); };
  const askFinish = () => { if (session.status === 'running' && (shell || custom && !chat || state === 'working' || state === 'waiting')) setConfirmFinish(true); else finish(); };
  // Over a terminal channel's terminal rather than above it: in the flow it would shrink the terminal, and the CLI would
  // be resized and redraw as each approval prompt appears and again when it is answered.
  const attention = session.status === 'running' && session.attention ? <div className={`session-attention ${chat ? '' : 'over-terminal'}`} role="alert"><span aria-hidden="true">◆</span><span>{session.attention.message}</span></div> : null;
  const openLog = () => { useWorkspaceStore.setState({ historyMode: 'failed', recoverySessionId: session.id }); setView('history'); };
  // The tile is a focus target: Enter starts an idle channel, otherwise moves into its terminal.
  const onTileKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || event.key !== 'Enter') return;
    event.preventDefault();
    if (state === 'idle') start(); else focusTerminal(session.id);
  };
  // The panel in the middle of a channel that has not started holds its Start; the header has one only while that panel
  // is not drawn (its settings or its saved conversation are open, or it is a chat, whose message box starts it), so an
  // idle tile always has one, never two (1.72).
  const welcome = showsWelcome(session, controlsOpen, conversation, chat && !session.roundTable);
  const action = state === 'idle' ? welcome ? null : <button className="tr-action start" aria-label="Start channel" title="Start channel (Enter on the tile)" onClick={start}><Play size={12} aria-hidden="true" />Start<kbd aria-hidden="true">⏎</kbd></button>
    : state === 'waiting' ? <button className="tr-action waiting" aria-label={chat ? 'Answer in the chat' : 'Answer in terminal'} title={chat ? 'Go to the request waiting in this chat' : "Go to this channel's terminal to answer the CLI"} onClick={() => focusTerminal(session.id)}>Answer</button>
    : (session.cloud || session.docker) && (state === 'finished' || state === 'failed') ? <button className="tr-action start" title="Start locally. For Docker or cloud, use Engine settings." onClick={start}>Start locally</button>
    : state === 'failed' ? <><button className="tr-action retry" onClick={start}>Retry</button><button className="tr-action ghost" onClick={openLog}>Open log</button></>
    : handing ? <button className="tr-action limit" title={handoffTitle} onClick={() => setView('memory')}>{HANDOFF_LABEL[shown]}</button>
    : state === 'finished' && !shell ? <button className="tr-action ghost" onClick={() => { useWorkspaceStore.setState({ reviewSessionId: session.id }); setView('diff'); }}>Review changes<kbd aria-hidden="true">G C</kbd></button>
    : null;
  // The channel's numbers: in its header when the tile is wide enough, else in its footer (tile.css).
  const scope = (place: 'head' | 'foot') => <ScopeStrip place={place} sessionId={session.id} state={state} engine={engine} limit={barRatio} limitName={contextRatio !== null ? 'Context' : 'Budget'} chat={chat} tokens={(custom && !hermes) || engine === 'gemini' && !measured ? null : today.tokens} contextUsed={contextUsed}
        tokensTitle={custom && !hermes ? 'Trace does not count a custom agent’s tokens.' : engine === 'gemini' && !measured ? 'Not measured yet. Gemini records a request when it ends, and Trace reads it within a few seconds; two Gemini channels started in one folder are counted when they quit.' : today.tokens > 0 ? `New tokens in this channel today, across restarts: ${today.tokens.toLocaleString()}.${usage ? ' ' + tokenDetail(usage) : ''}` : usage ? tokenDetail(usage) : 'Waiting for structured CLI usage'} limitLabel={contextRatio !== null ? `Context ${Math.round(contextRatio * 100)}% (near its limit from 80%)` : `Channel budget ${Math.round((barRatio ?? 0) * 100)}% used (near its limit from 80%)`} />;
  const facts = [
    stopping ? 'Stopping the CLI and what it started…' : session.pid ? 'Running' : session.status === 'starting' ? 'Checking the CLI…' : session.exitCode !== null ? (session.exitCode === 0 ? 'Ended normally' : `Ended with exit code ${session.exitCode}`) : 'Ready to start',
    cwd ? `Folder ${folderName(cwd)}` : 'No folder chosen',
    usage ? `Cost ${dollars(usage.cost)}` : null,
    context ? `Context ${compact(context.used)} of ${compact(context.limit)}` : contextUsed !== null ? `Context ${compact(contextUsed)}` : null,
    compacted ? 'Handoff saved, then compacted' : null,
  ].filter(Boolean);
  // Replied clears when the person looks at the reply: the terminal or conversation is clicked, focused or typed in. The
  // header's controls (Maximize, the controls button) are not looking at it, so they leave the mark (1.72).
  const seenIn = (target: EventTarget) => { if (session.unseen && target instanceof Element && target.closest('.terminal-frame')) useWorkspaceStore.getState().markSeen(session.id); };
  // The row stands open while what it opened is in use: the settings, a conversation, the question Close asks.
  const detailOpen = detailPinned || controlsOpen || conversation || confirmClose || confirmFinish;
  return (
    <article ref={tile} style={custom ? { '--ch': look.color } as CSSProperties : undefined} className={`session-tile tr-tile ${engine} state-${state} ${controlsOpen ? 'config-open' : ''} ${detailOpen ? 'detail-open' : ''} ${focusedSessionId === session.id ? 'selected' : ''} ${confirmClose || confirmFinish ? 'closing' : ''} ${large ? 'large' : ''}`}
      data-session={session.id} onFocusCapture={(event) => { useChannel(session.id); seenIn(event.target); /* The desktop leads this channel's size again (1.35.2). */ if (session.status === 'running') void window.codingHub?.focusChannel?.({ sessionId: session.id }).catch(() => {}); }} onPointerDownCapture={(event) => seenIn(event.target)} data-status={session.status} data-state={state} data-account={tone} aria-label={`${name} channel ${channel}${account ? `, ${account.name} account` : ''}`} tabIndex={0} aria-describedby={CHANNEL_KEYS_ID} onKeyDownCapture={(event) => { /* Typing in it (focus already there, so no focus event) is looking at it too. */ seenIn(event.target); }} onKeyDown={onTileKey}>
      <div className="tr-tile-top">
        <header className="tile-header tr-tile-head">
          <span className="tile-drag-handle" title="Drag to reorder"><GripVertical size={14} /></span>
          <EngineAvatar engine={engine} agentId={agentId} title={engineName} />
          {/* The engine's name stays in the badge for screen readers; the avatar shows it. */}
          <span className="tr-ch-badge" title={engineName}>CH{channel}<span className="tr-ch-engine">{engineName}</span></span>
          {/* A heading, so a screen reader can move from channel to channel. */}<h2 className="tr-tile-name" title={topic ? `${name}: ${topic}` : name}>{name}</h2>
          {topic && <span className="tr-tile-topic" title={topic}>{topic}</span>}
          {/* The numbers and the model sit at the right with the account and state, as before 1.72 (the owner's choice). */}
          <span className="tr-spacer" />
          {scope('head')}
          {shell ? <span className="tr-tile-model model-name" title="Your login shell, or PowerShell on Windows">shell</span> : <span className="tr-tile-model model-name" title={session.docker && session.status === 'running' ? 'Disposable Docker copy. Edits are discarded on exit.' : session.cloud && session.status === 'running' ? 'The provider controls this cloud session. Stopping the terminal may leave the task running.' : (reportedModel ? `Model in use: ${reportedModel}${model ? ` (chosen in this channel's settings: ${model})` : ''}` : model ? `Model chosen in this channel's settings: ${model}` : lastModel ? `Last used: ${lastModel}. The CLI's own default applies until this run reports its model.` : 'The CLI’s own default model (shown once the channel reports it)') + (knownEffort ? ' · Reasoning effort: ' + knownEffort : effort ? ' · The CLI has not reported a reasoning level.' : '')}>{headerModel}</span>}
          {account && <span className="tr-profile-chip account-profile-chip ui-badge" data-account={tone} title={`Claude account: ${account.name}`}>{account.name}</span>}
          {preview && <button className="tr-action ghost" title={`Open the app at ${previewLabel(preview.url)}`} aria-label={`Preview: open the app at ${previewLabel(preview.url)} from channel ${channel}`} onClick={() => void openPreview(session.id)}><AppWindow size={12} aria-hidden="true" />Preview</button>}
          {action}
          {large && !shell && cwd && <button className={`tr-detail-button ${changesOpen ? 'selected' : ''}`} title="What changed in this channel’s folder" aria-pressed={changesOpen} onClick={() => useSidebar.setState({ changes: !changesOpen })}><FileDiff size={13} className="tr-detail-icon" /><span className="tr-detail-label">Changes</span></button>}
          {large && !marked && <button className="tr-detail-button" title={FINISH_TITLE} disabled={session.status === 'starting' || stopping} onClick={askFinish}><CircleCheck size={13} className="tr-detail-icon" /><span className="tr-detail-label">Mark finished</span></button>}
          <button className={`tr-detail-button icon tr-tile-more ${detailOpen ? 'selected' : ''}`} title={detailOpen ? 'Hide this channel’s controls' : 'Show this channel’s controls: Stop, Settings, Maximize and more'} aria-label={`Controls of channel ${channel}`} aria-expanded={detailOpen} onClick={() => { /* Closing it closes what holds it open too (the settings, the conversation, the close question), or the press would do nothing. */ if (detailOpen) { setControlsOpen(false); setConversation(false); setConfirmClose(false); setConfirmFinish(false); } setDetailPinned(!detailOpen); }}><Ellipsis size={14} aria-hidden="true" /></button>
          <span className="tr-state-chip ui-badge" role="status" data-glyph={meta.glyph} aria-label={`Channel ${channel} ${meta.word.toLowerCase()}`}><i className="dot" aria-hidden="true" /><span className="tr-state-word">{meta.word}</span></span>
        </header>
        <div className="tr-tile-detail">
          {/* One span a fact, each after the first with its separator: a fact with no room leaves whole (tile.css). */}
          <span className="tr-detail-facts" title={[cwd, session.pid ? `Process ID ${session.pid}` : null].filter(Boolean).join(' · ') || undefined}>{facts.map((fact, index) => <span key={index}>{index ? ' · ' : ''}{fact}</span>)}</span>
          {session.status === 'running' && <button className="tr-detail-button icon" title="Interrupt current operation (Ctrl+C)" aria-label={`Interrupt channel ${channel}`} onClick={interrupt} disabled={stopping}><OctagonPause size={13} /></button>}
          {session.status === 'running'
            ? <button className="tr-detail-button stop" title={session.cloud ? 'Disconnect the terminal. The hosted task may continue.' : 'Stop the CLI and its child processes'} onClick={() => void stop()} disabled={stopping}>{stopping ? <LoaderCircle size={13} className="spin" /> : <Square size={12} className="tr-detail-icon" />}<span className="tr-detail-label">{stopping ? 'Stopping' : 'Stop'}</span></button>
            : state === 'finished' && !session.cloud && !session.docker && <button className="tr-detail-button" title="Start this channel again" onClick={start}><RotateCcw size={13} className="tr-detail-icon" /><span className="tr-detail-label">Restart</span></button>}
          {!shell && !chat && resumeId && <button className={`tr-detail-button ${conversation ? 'selected' : ''}`} title="The whole conversation, including what was said before restarts" aria-label={`Conversation of channel ${channel}`} aria-pressed={conversation} onClick={() => setConversation(!conversation)}><MessagesSquare size={13} className="tr-detail-icon" /><span className="tr-detail-label">Conversation</span></button>}
          <button className={`tr-detail-button ${controlsOpen ? 'selected' : ''}`} title="Engine settings" aria-label={`Engine settings for channel ${channel}`} aria-expanded={controlsOpen} onClick={() => setControlsOpen(!controlsOpen)}><Settings2 size={13} className="tr-detail-icon" /><span className="tr-detail-label">Settings</span></button>
          {tasked && <button className="tr-detail-button" title="Give this channel a task" aria-label={`Give channel ${channel} a task`} onClick={() => newTaskFor(session.id)}><ClipboardList size={13} className="tr-detail-icon" /><span className="tr-detail-label">Task</span></button>}
          {!shell && undoUnavailable && <button className="tr-detail-button" aria-disabled="true" title={undoUnavailable} aria-label={`Undo last turn is unavailable: ${undoUnavailable}`}><Undo2 size={13} className="tr-detail-icon" /><span className="tr-detail-label">Undo last turn</span></button>}
          {!switchedOff && <button className="tr-detail-button" title="Duplicate" aria-label={`Duplicate channel ${channel}`} disabled={sessionCount >= MAX_CHANNELS} onClick={() => showAdded(() => addSession(engine, session.id))}><Copy size={13} className="tr-detail-icon" /><span className="tr-detail-label">Duplicate</span></button>}
          {!focusedSessionId && placeCount > 1 && <><button className="tr-detail-button icon" title="Move earlier (Alt+Shift+Left)" aria-label={`Move channel ${channel} earlier`} disabled={placeAt <= 0} onClick={() => useWorkspaceStore.getState().moveTile(session.id, -1)}><ArrowLeft size={13} /></button><button className="tr-detail-button icon" title="Move later (Alt+Shift+Right)" aria-label={`Move channel ${channel} later`} disabled={placeAt < 0 || placeAt >= placeCount - 1} onClick={() => useWorkspaceStore.getState().moveTile(session.id, 1)}><ArrowRight size={13} /></button></>}
          <button className="tr-detail-button" title={focusedSessionId ? 'See all channels at once' : 'Show this channel alone'} aria-label={focusedSessionId ? 'Restore grid' : `Isolate channel ${channel}`} onClick={() => { if (focusedSessionId) showGrid(); else openChannel(session.id); }}>{focusedSessionId ? <Minimize2 size={13} className="tr-detail-icon" /> : <Maximize2 size={13} className="tr-detail-icon" />}<span className="tr-detail-label">{focusedSessionId ? 'Restore' : 'Maximize'}</span></button>
          {!large && !marked && <button className="tr-detail-button" title={FINISH_TITLE} aria-label={`Mark channel ${channel} finished`} disabled={session.status === 'starting' || stopping} onClick={askFinish}><CircleCheck size={13} className="tr-detail-icon" /><span className="tr-detail-label">Mark finished</span></button>}
          {confirmFinish ? <ConfirmStep question={`Stop ${engineName} and mark channel ${channel} finished?`} action="Stop and finish" busy={stopping} onConfirm={finish} onCancel={() => setConfirmFinish(false)} /> : confirmClose
            ? <ConfirmStep question={`Stop ${engineName} and close channel ${channel}?`} action="Stop and close" busy={stopping} onConfirm={() => { setConfirmClose(false); void close(); }} onCancel={() => setConfirmClose(false)} />
            : <button className="tr-detail-button" title="Stop and close (keep at least one channel)" aria-label={`Close channel ${channel}`} disabled={channelCount <= 1 || session.status === 'starting' || stopping} onClick={() => { if (closeAsks(session.status)) setConfirmClose(true); else void close(); }}><X size={13} className="tr-detail-icon" /><span className="tr-detail-label">Close</span></button>}
        </div>
      </div>
      {/* Only what the next launch reads is locked while the channel runs (the two fieldsets); its name and budget alerts are not launch settings, so they stay open, as on the phone. */}
      {controlsOpen && <div className="session-config"><fieldset className="session-config-part" disabled={busy}>
        {!chat && !resumeId && !session.roundTable && !session.preparedRequest && !session.startup && !switchedOff && (engine === 'claude' || engine === 'codex' || engine === 'gemini') &&
          <><CloudTerminalControl key={engine} engine={engine} info={engines.find(item => item.engine === engine)} available={Boolean(cwd)} start={(cloud) => { setControlsOpen(false); void startSession(session.id, { cloud }); }} />
            <details className="cloud-terminal docker-terminal"><summary>Docker sandbox</summary>
              <small className="ui-hint">Use a separate Docker login for this project. The sandbox starts from the last commit. Changes disappear when it closes. Regular Start runs locally.</small>
              {(['login', 'terminal', 'offline'] as const).map((docker, index) => <button key={docker} type="button" className="button secondary" disabled={!cwd}
                onClick={() => { setControlsOpen(false); void startSession(session.id, { docker }); }}>{['Sign in inside Docker', 'Run with network', 'Run offline'][index]}</button>)}
            </details></>}
        {isAgentConfig(session.config) && <EngineControls config={session.config} directory={cwd} onChange={(config) => updateConfig(session.id, config)} />}
        <label className="binding-control ui-field">Working folder<select aria-label="Working folder" value={session.binding.mode} onChange={(event) => updateBinding(session.id, event.target.value === 'workspace' ? { mode: 'workspace' } : { mode: 'independent', cwd: rootDirectory ?? '' })}><option value="workspace">Use workspace root</option><option value="independent">Independent repository</option></select></label>
        {session.binding.mode === 'independent' && <label className="binding-control ui-field">Repository path<input aria-label="Repository path" value={session.binding.cwd} placeholder="Absolute folder path" onChange={(event) => updateBinding(session.id, { mode: 'independent', cwd: event.target.value })} spellCheck={false} /><button className="button secondary" type="button" onClick={() => void window.codingHub?.pickDirectory().then((directory) => { if (directory) updateBinding(session.id, { mode: 'independent', cwd: directory }); }).catch(() => useWorkspaceStore.getState().setSessionError(session.id, 'Folder picker unavailable. Use Projects to enter a path.'))}><FolderOpen size={13} />Choose folder</button></label>}
        </fieldset>
        <SessionPreferences session={session} busy={busy} />
        <fieldset className="session-config-part" disabled={busy}>
        <StartStepSettings session={session} />
        <WorktreeControls session={session} />
        </fieldset>
        {busy && <p className="control-note">Stop the channel to change its next launch settings.</p>}
      </div>}
      {session.status === 'running' && peekCoachingPrompt(session.id) && <div className="session-error notice"><span>{peekCoachingPrompt(session.id)?.taskId ? 'Its task from a bot routine. Finish any CLI trust or setup prompts first.' : peekCoachingPrompt(session.id)?.label === 'Send first request' ? 'Its first request from Start in order. Finish any CLI trust or setup prompts first.' : peekCoachingPrompt(session.id)?.label === SETUP_NOTE_LABEL ? 'This worktree’s setup did not finish, and the agent has not been told yet. Finish any CLI trust or setup prompts first.' :'Finish any CLI trust or setup prompts first. This request asks the agent to read your prepared report.'}</span><button className="button secondary small" onClick={() => { const prepared = peekCoachingPrompt(session.id); if (prepared) { setCoachingSent(true); void (prepared.taskId ? sendPreparedTask(prepared.taskId, session.id).then((why) => !why) : sendPrompt(prepared.prompt)).then((sent) => { if (sent) takeCoachingPrompt(session.id); setCoachingSent(false); }); } }} disabled={coachingSent}>{peekCoachingPrompt(session.id)?.label ?? 'Send prepared request'}</button></div>}
      {/* One row for the check result and Undo last turn, wrapping only when the tile is too narrow for both: each was a row of its own, which a laptop's tiles could not spare. */}
      <div className="tile-bars"><AutoCheckLine sessionId={session.id} />{!shell && <UndoTurnLine sessionId={session.id} channel={channel} folder={cwd} />}</div>
      {chat && attention}
      {session.error && <div className={`session-error failure ${strip.open ? 'open' : ''}`} role="alert"><CircleAlert size={14} />{strip.open ? <span>{errorText(session.error)}</span> : <span className="session-error-lines" ref={strip.lines}>{closedError.lines.map((line, at) => <span key={at} title={line}>{line}</span>)}</span>}{!busy && session.exitCode !== null && session.exitCode !== 0 && engine === 'codex' && <button className="quiet-button small" onClick={() => { useWorkspaceStore.getState().resetCodexConfig(session.id); useWorkspaceStore.getState().setSessionError(session.id, 'Model and reasoning overrides cleared. The next launch starts a fresh conversation using local CLI defaults; the old conversation remains in native history.'); }}>Use Codex CLI defaults</button>}{!busy && setupView && <button className="quiet-button small" onClick={() => setView(setupPage(setupView))}>{SETUP_TARGETS[setupView]}</button>}{(closedError.more || strip.cut || strip.open) && <button className="quiet-button small session-error-more" aria-expanded={strip.open} aria-label={`${strip.open ? 'Show less' : 'Show all'} of channel ${channel}'s error`} onClick={() => strip.setOpen(!strip.open)}>{strip.open ? 'Show less' : 'Show all'}<ChevronDown size={16} aria-hidden="true" /></button>}{/* A narrow tile's header has no room for Open log (tile.css, 400 px), and a tile on screen has no notice to carry it. */}{state === 'failed' && <button className="quiet-button small session-error-log" onClick={openLog}>Open log</button>}</div>}
      {switchedOff && <div className="session-error warning" role="status"><Info size={14} /><span>{engineOffNote(engine as CLIEngine)}</span></div>}
      {hermesNote && <div className="session-error warning" role="note"><TriangleAlert size={14} /><span>{hermesNote}</span></div>}
      {mentionNote && !chat && <div className="session-error warning" role="status"><Info size={14} /><span>{mentionNote}</span><button className="icon-button" aria-label="Close this note" onClick={() => dismissTerminalNote(session.id)}><X size={13} /></button></div>}
      {!busy && !profileId && engines.find((item) => item.engine === engine)?.authentication?.state === 'not-authenticated' && <div className="session-error warning" role="status"><TriangleAlert size={14} /><span>CLI reports no login. Open Accounts & connections to sign in before starting.</span></div>}
      {alerts.length > 0 && <details className="budget-notice"><summary>Usage target notice · {alerts.length} {alerts.length === 1 ? 'threshold' : 'thresholds'}</summary>{alerts.map((alert) => <p key={alert}>{alert}</p>)}<p>Reported usage and estimates can lag. These alerts do not enforce provider billing limits.</p></details>}
      <div className={`terminal-frame ${session.status === 'idle' && !session.runId ? 'terminal-idle' : ''} ${chat ? 'chat-frame' : ''}`}>{chat ? <Suspense fallback={null}><ChatView session={session} /></Suspense> : <><TerminalViewport session={session} name={engineName} channel={channel} />{attention}</>}{conversation && !chat && resumeId && <div className="transcript-overlay"><TranscriptView agent={claude ? 'Claude Code' : engine === 'gemini' ? 'Gemini' : 'Codex'} load={() => workbench<ChannelTranscript>({ action: 'channel-transcript', sessionId: session.id })} /></div>}{welcome && <div className="session-welcome">
        {/* No 40 px engine tile stacked over the name (1.72): the header's avatar and the tile's edge already say whose it is. */}
        <h3>{chat ? engineName : claude ? 'Claude Code' : shell ? 'Terminal' : engine === 'gemini' ? 'Gemini' : custom ? look.name : 'Codex'}</h3>
        {/* A channel Prepare coaching made says what it is for and what comes next; its folder reads as the report (audit F13). */}
        {isCoachingChannel(session) && <p className="session-welcome-note">Your coaching report is ready. Start, finish any CLI setup prompts, then press Send coaching request.</p>}
        <p>{resumeId ? 'Continues your saved conversation.' : shell ? 'Your shell, in this folder. Nothing it prints is recorded.' : chat ? `${claude ? 'Claude Code' : engine === 'gemini' ? 'Gemini' : custom ? look.name : 'Codex'} as a conversation.` : 'Your account, tools and folder.'}{shell ? '' : ' CLI permissions and approvals apply.'}</p>
        {/* The folder opens the channel's settings, where its folder is chosen; with no project yet, it opens Projects. */}
        <div className="welcome-actions">
          {cwd ? <button className="button secondary welcome-directory" aria-label={`${isCoachingChannel(session) ? 'Coaching report' : folderName(cwd)} · channel ${channel} settings`} title={`Channel settings · ${cwd}`} onClick={() => setControlsOpen(true)}><Folder size={14} /><span>{isCoachingChannel(session) ? 'Coaching report' : folderName(cwd)}</span></button>
            : <button className="button secondary welcome-directory" aria-label={`Choose project for channel ${channel}`} onClick={() => setView('projects')}><Folder size={14} /><span>Choose project</span></button>}
          <button className="button primary" aria-label="Start channel" title="Start this channel (Enter on the tile)" onClick={start}><Play size={14} aria-hidden="true" />Start</button>
        </div>
      </div>}</div>
      {scope('foot')}
      {tasked && <TaskStrip sessionId={session.id} />}
      {!chat && <PastedImages sessionId={session.id} />}
    </article>
  );
});
