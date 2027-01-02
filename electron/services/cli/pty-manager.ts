import { stopProcess, type StopDependencies } from './stop-process';
import { stripVTControlCharacters } from 'node:util';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { IPty, IPtyForkOptions } from 'node-pty';
import type { AgentConfig, ChannelConfig, CLIEngineConfig, CustomChannelConfig, PermissionLevel, SeatEngine } from '../../../shared/types';
import type { AgentDefinition } from '../../../shared/agent-definition';
import { CustomStatusReader, type CustomStatusChange } from '../agents/status';
import { isAgentConfig, isBuiltInAgent, isChatRun, submitDelay, typedRequest } from '../../../shared/types';
import { inputPieces } from '../../../shared/input-pieces';
import type { AgentRunningSession, BuiltInRunningSession, RunningSession, RunReference, SessionEvent, EngineInfo } from '../../../shared/ipc';
import { isPersonInput } from '../../../shared/terminal-input';
import { MAX_CHANNELS, ackSessionSchema, levelFor, permissionLevel, chatRequestSchema, resizeSessionSchema, runReferenceSchema, startSessionSchema, writeSessionSchema } from '../../../shared/schemas';
import { cloudArguments } from './cloud-terminal';
import { buildGeminiSeatLaunch, buildLaunch, HubError, launchedLevel } from './engine-adapter';
import { discoverEngine, freshHostEnvironment } from './discovery';
import { AUTH_TIMED_OUT } from './auth-status';
import { geminiConversations } from './gemini-conversations';
import { cleanMessage, codexApproval, GeminiStatusReader, OscNotifications, type GeminiStatus } from './attention';
import type { AttentionKind } from '../../../shared/terminal-approval';
import { ScreenReader } from './screen-reader';
import { conptyOptions, nodePty, ptyProcessEnded } from './native-pty';
import { CHAT_ARGS, ClaudeStream, type ChatStream } from '../chat/claude-stream';
import { CodexStream, withinFolder, type CodexThreadOptions } from '../chat/codex-stream';
import { GeminiStream } from '../chat/gemini-stream';
import { GEMINI_MEMORY_SERVER } from '../hub/gemini-plugin';
import { handoffRequest, handoffTag } from '../../../shared/hub';
import { AcpStream, type AcpAgent, type AcpOptions } from '../chat/acp-stream';
import { isEdit, RoundTables, type TableHost } from '../chat/round-table';
import { legacySeats, ReviewChains } from '../chat/review-chain';
import { spawnChatProcess, type ChatProcess } from '../chat/chat-process';
import { cleanTopic, goodTopic, TOPIC_ASKS, TOPIC_EVERY, TOPIC_ID, topicContext, topicPrompt } from '../chat/topic';
import { suggest, suggestionPrompt, type SuggestEngine, type SuggestionUsage } from '../chat/suggest';
import type { Executable } from './discovery';
import { askedQuestions, isSideConfig, type ChatEnvelope, type ChatEvent, type ChatImage, type ModelChange, type RoundTableState, type StopBy } from '../../../shared/chat';
import { effortLabel, isClaudeEffort, withModel } from '../../../shared/model-name';
import { HERMES_ID } from '../../../shared/hermes';
import { repositoryState } from '../workbench/repository-state';
import { ChatTape, SEED, seededIds, type ChatAction, type ReplayFailure } from '../chat/chat-tape';
import { JOURNAL_BYTES, type JournalEntry } from '../runner/journal';
import { BOT_CHAT_LIMIT } from '../../../shared/bot-chat';
import { allowedAlone, DECLINED_ALONE, READ_RULES, toolAsked } from '../../../shared/bot-channel';
import { splitFiles } from '../../../shared/attached-files';
import { fromDiscord } from '../../../shared/bot-discord';
import { sourceFile } from '../bots/lead-files';

/** The runs of a table's seats other than its lead, which have no tile of their own. */
const hiddenRuns = (table: RoundTableState) => (table.seats ?? []).slice(1).map((seat) => seat.runId);

function canonical(directory: string) {
  let resolved = path.resolve(directory); try { resolved = realpathSync(resolved); } catch { /* Missing paths compare as given. */ }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
/** True when `candidate` is `directory` or any folder below it, after resolving links. */
export function isWithinDirectory(directory: string, candidate: string): boolean {
  const relative = path.relative(canonical(directory), canonical(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

/**
 * Windows' own sudo setting: 0 or missing is off, 1 opens a new window, 2 runs without input, 3 runs inline. Read with
 * reg.exe off the main process, each time, so turning sudo on applies to the next Terminal channel.
 */
/** How much of a run's raw output is kept for its exit diagnostic. */
const OUTPUT_TAIL = 8192;
/** How long Stop waits for a custom agent's cancelled chat turn to end before ending its program (terminate). */
export const CANCEL_WAIT_MS = 5000;
/** How long Stop gives a Hermes terminal after its Ctrl+C before ending it (its gateway's turn ended in 0.27 s). */
export const TERMINAL_INTERRUPT_MS = 1500;
/**
 * A run's last output as the text of its exit diagnostic, at most 2,000 characters. The Windows console repaints by
 * moving the cursor, not with newlines, so those moves become line breaks to keep repainted lines apart. Both cuts (the
 * raw tail kept per run, and the 2,000 characters) can fall inside a line or an escape sequence; the text then starts
 * at the next whole line, so a diagnostic never opens with the end of one ("5x30" of "SIZE:85x30").
 */
/**
 * Every control sequence whole (ECMA-48: parameters 0x30-0x3f, intermediates 0x20-0x2f, a final 0x40-0x7e). Node's
 * stripVTControlCharacters leaves those with `<`, `>` or a space, which Codex sends as it exits (`ESC[<1u`, `ESC[>4;0m`,
 * `ESC[0 q`): their remains stood before the error in the channel's banner (1.43.0).
 */
const CONTROL_SEQUENCE = /\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g;
export function exitTail(output: string): string {
  const text = stripVTControlCharacters(output.replace(/\x1b\[\d*(?:;\d*)?H/g, '\n').replace(CONTROL_SEQUENCE, '')).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  const kept = text.slice(-2000), at = kept.indexOf('\n');
  const cut = output.length >= OUTPUT_TAIL || text.length > 2000;
  return cut && at >= 0 && kept.slice(at + 1).trim() ? kept.slice(at + 1).trim() : kept;
}

/**
 * Ctrl+Z pressed in an agent's channel on a Mac or Linux. Claude Code (and others) stop themselves on it and wait for a
 * shell's `fg`, but Trace starts agents with no shell around them: the channel would stay stopped, its typing only echoed
 * below the last screen. Not sent; a Terminal channel has its shell and keeps the key, and Windows has no such stop.
 */
/**
 * The line a side question's thread gets when Trace declines what it asked. Claude's plan mode and Codex's read-only
 * sandbox keep the copy from changing the project. Hermes Agent (the one custom agent that offers a copy, docs/hermes.md)
 * has no read-only mode or toolset an ACP session can choose: it runs the shell commands it does not find dangerous
 * without asking, so its line says what can still run.
 */
export const sideDeclined = (engine: RunningSession['engine'], agentName: string | undefined, toolName: string, edit: boolean) => engine === 'custom'
  ? `Trace declined ${toolName}: Trace declines everything a side question asks to do. ${agentName ?? 'This agent'} still runs, without asking, the shell commands it does not find dangerous, so this copy can change the project through them.`
  : `Trace declined ${toolName}: a side question reads the project but does not change it${edit ? '' : ', so it runs only what Codex counts as safe'}.`;
export const suspendsAgent =(engine: RunningSession['engine'], data: string, platform: NodeJS.Platform = process.platform) => platform !== 'win32' && engine !== 'shell' && /^\x1a+$/.test(data);

export function windowsSudoMode(): Promise<number> {
  return new Promise((resolve) => execFile('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Sudo', '/v', 'Enabled'], { encoding: 'utf8', timeout: 3000, windowsHide: true }, (error, output) => {
    // No key: sudo was never turned on.
    const value = error ? undefined : /Enabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(output)?.[1]; resolve(value ? parseInt(value, 16) : 0);
  }));
}
/** Windows' sudo.exe (Windows 11 24H2 and later); without it the sudo setting is never read. */
export function windowsSudoPath(env: Record<string, string>): string { return path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'sudo.exe'); }
/** Shown in a Windows terminal that could not start as administrator, unless PowerShell already is one. */
const NOT_ADMIN = "if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'Trace: this terminal is not running as administrator. To open terminals as administrator, turn on sudo in Windows Settings > System > Advanced and set it to Inline.' -ForegroundColor Yellow }";
/**
 * The program a Terminal channel runs: PowerShell on Windows, as administrator through Windows' sudo when it runs
 * inline (Windows asks for approval each time), otherwise the person's login shell (as Terminal.app starts it),
 * falling back to zsh on macOS and bash elsewhere. `sudoMode` is windowsSudoMode()'s answer, read beforehand.
 */
export function shellProgram(env: Record<string, string>, platform: NodeJS.Platform = process.platform, exists: (file: string) => boolean = existsSync, sudoMode: () => number = () => 0): { file: string; args: string[]; name: string } {
  if (platform === 'win32') {
    const system = path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32');
    const powershell = path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'); const file = exists(powershell) ? powershell : 'powershell.exe';
    const sudo = windowsSudoPath(env);
    if (exists(sudo) && sudoMode() === 3) return { file: sudo, args: ['--inline', file, '-NoLogo'], name: 'PowerShell (administrator)' };
    return { file, args: ['-NoLogo', '-NoExit', '-Command', NOT_ADMIN], name: 'PowerShell' };
  }
  const file = env.SHELL && path.isAbsolute(env.SHELL) && exists(env.SHELL) ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  return { file, args: ['-l'], name: path.basename(file) };
}

type Spawn = (file: string, args: string[], options: IPtyForkOptions) => IPty;

/** What the background runner keeps with a terminal so a Trace that opens again knows its channel (docs/background-runner.md). */
export interface HeldMeta { session: RunningSession; nativeKey?: string; config: ChannelConfig; chat?: HeldChat; [extra: string]: unknown }
/**
 * A chat kept in the runner (docs/background-runner.md, section 10): what its stream was built with, so a Trace that
 * opens again builds it the same way and replays its journal into it. `seed`: where its ids come from (chat-tape.ts).
 */
export interface HeldChat { seed: string; level: PermissionLevel; codex?: Omit<CodexThreadOptions, 'ids'>; gemini?: GeminiChat }
/** What a Gemini chat's stream is built with: the safe commands setting as it was when the chat started, as what Trace answers by itself depends on it. */
type GeminiChat = Pick<AcpOptions, 'cwd' | 'model' | 'resumeId' | 'bot' | 'safeCommands'>;
/** A chat process in the runner: Trace's notes go into its journal. */
export type NotedChat = ChatProcess & { note(bytes: Buffer): void; /** Its state now, for the journal to start again from; false when that runner cannot (chat-tape.ts). */ checkpoint?(bytes: Buffer): boolean };
/** A run the runner kept while Trace was closed. A chat comes with its journal (null when it could not be read) instead of a tail. */
export interface HeldRun { pty: IPty; meta: HeldMeta; tail: string; journal?: { overflowed: boolean; entries: JournalEntry[] } | null }
/** A held terminal that can say its output was skipped (runner/client.ts's RunnerPty): `kept` is all it kept, to draw again. */
export interface Redrawable { onRedraw(listener: (kept: string) => void): unknown }
/** The background runner, for terminal runs: they start there and outlive Trace. */
export interface HeldTerminals {
  spawn(file: string, args: string[], options: IPtyForkOptions, meta: HeldMeta): Promise<IPty>;
  /** A chat run there, with its journal, when the holder keeps chats (a runner whose welcome says `notes`); rejects when it cannot. */
  spawnChat?(file: string, args: string[], options: IPtyForkOptions, meta: HeldMeta): Promise<NotedChat>;
  /** The terminal this channel ran before Trace closed, still running there, with its kept output; null when none. */
  take(sessionId: string): Promise<HeldRun | null>;
  /** A terminal take() handed over that the start then did not use (it was cancelled): kept running, to be taken again. */
  giveBack?(sessionId: string): void;
  /** The runs whose terminals kept running while Trace was closed (taken up or not yet): their files must stay. */
  keptRuns?(): Promise<string[]>;
}

/**
 * Flow control (xterm.js's flow-control guide): output the window has not yet drawn is counted, and past HIGH_WATER
 * the CLI is paused (it simply waits to write, nothing is lost) until the window's acknowledgements bring it under
 * LOW_WATER. A window that stops acknowledging cannot freeze a channel: after STALL_MS the CLI resumes regardless.
 */
/** A title the CLI gives its terminal (OSC 0 or 2): Claude Code's task summary, for phones. */
const TITLE = /\x1b\](?:0|2);([^\x07\x1b]{0,200})(?:\x07|\x1b\\)/g;
/** Windows job objects (runner/jobs.ts) for the runs Trace starts itself, as the runner has for its terminals. */
export interface RunJobs { add(pid: number): unknown; kill(pid: number): Promise<unknown>; drop(pid: number): unknown }

export const HIGH_WATER = 1024 * 1024; export const LOW_WATER = 256 * 1024; const STALL_MS = 5000;
/** How long a run whose screen stopped showing work must stay quiet before Trace takes the turn as ended (settledTurn). */
export const SETTLED_MS = !process.env.CODING_HUB_TEST_SETTLED_MS ? 8000 : Number(process.env.CODING_HUB_TEST_SETTLED_MS);
interface ManagedRun {
  owner: number;
  sandbox?: import('./agent-sandbox').SandboxProcess;
  /** Codex reports approval requests as OSC 9 notifications in its output. */
  osc?: OscNotifications;
  /** A Claude Code or Codex terminal's screen, read as a cross-check of its own signals (1.35.3, screen-reader.ts). */
  screen?: ScreenReader;
  /** Gemini CLI reports working, waiting (with the question) and done over OSC 7501; `since` is when the run started. */
  gemini?: { reader: GeminiStatusReader; last: GeminiStatus['state'] | null; asked?: string; since: number; known: Set<string> };
  /** A custom agent's run: Needs you and Done from the signals its definition names (agents/status.ts). */
  custom?: CustomStatusReader;
  /** Any other agent's OSC 7501 status, herdr's protocol, which Gemini speaks (1.43.0): read the same way, if the CLI sends it. */
  status7501?: { reader: GeminiStatusReader; last: GeminiStatus['state'] | null; asked?: string };
  /** When the screen last showed the agent start working, and when Trace last heard a turn end (the window was told). */
  workingAt?: number; turnEndAt?: number;
  /** What the window was last told of midTurn (reportTurn): its Working and Ready, as phones are told (RemoteServer `ready`). */
  turnShown?: boolean;
  /** The screen showed the agent stop working: the turn's end is confirmed once it stays quiet (settledTurn). */
  settle?: ReturnType<typeof setTimeout>;
  /** A custom agent's name: its Round Table seat's default name; and its id, which @names reach too. */
  agentName?: string; agentId?: string;
  session: RunningSession;
  pty: IPty;
  nativeKey?: string;
  outputTail: string;
  pendingData: string;
  flushTimer?: ReturnType<typeof setTimeout>;
  exit: Promise<void>;
  resolveExit: () => void;
  stopping: Promise<void> | null;
  finished: boolean;
  /** Output sent to the window and not yet acknowledged as drawn. */
  unacked: number; paused: boolean; stall?: ReturnType<typeof setTimeout>;
  /** The latest title the CLI gave its terminal (OSC 0/2): Claude Code's task summary, for phones. */
  title?: string;
  /** A chat channel: Claude's structured messages, turned into chat events for the window. */
  chat?: ChatStream;
  /** A chat run was sent a message and has not ended that turn yet (its `done` has not come). */
  turnOpen?: boolean;
  /** When that turn's message was sent and its first line, which says whose it is (chatState); none for a turn taken up from the runner. */
  turnFrom?: { at: string; head: string };
  /** The level a terminal was started at: what its CLI runs at until it is started again. */
  launchLevel?: PermissionLevel;
  /** The level the person set, while a bot routine's turn runs this chat at less (capTurn): it goes back to it when the turn ends. */
  restoreLevel?: PermissionLevel;
  /** Taken up from the background runner while it was held lower so, by a cap this Trace knows nothing of: it goes back only once nothing runs (restoreLevel). */
  keptLow?: boolean;
  /** An agent's message is, or was, among what holds it lower (TurnCap.alone): a restart then does not learn the person's level. */
  agentHeld?: boolean;
  /** A turn from Discord made its Ask Claude's default mode (strictAsk), until its cap ends. */
  strict?: boolean;
  /** Its Ask really asks (realAsk): a bot's chat or task, or a turn held at Ask. */
  asking?: boolean;
  /** How a bot's chat was set up when it started (BotService.launchStamp), so a turn from Discord can tell it is stale. */
  stamp?: string;
  /** Called once with that turn's `done` (Stop waits for it: terminate). */
  turnEnded?: () => void;
  /** A Hermes chat's session, once a turn went out in it: what Hermes' gateway is asked to stop (hermes-gateway.ts). */
  hermesSession?: string;
  /** A Hermes chat's second viewer in Hermes' gateway (watchHermes): the model that answered, fallbacks, subagents. */
  hermesWatch?: { close(): void };
  /** The person pressed Stop during that turn: a reply they stopped is never continued after a restart. */
  stopped?: boolean;
  /** Its terminal is in the background runner: quitting Trace leaves it running (docs/background-runner.md). */
  held?: boolean;
  /** A held run left running by a quit (dispose(false)): watched still, never stopped or counted, until reopen() takes it back. */
  released?: boolean;
  /** Started here and put in a Windows job (`jobs`): Stop ends the job too, and its end lets go of it. */
  job?: boolean;
  /** A side chat (a copy of a Claude conversation or a Codex thread, `forkOf`): it reads but does not edit, and has no channel of its own. */
  side?: boolean;
  /** A chat kept in the background runner: what Trace does to its stream is noted in its journal (chat-tape.ts). */
  tape?: ChatTape;
  /** A Codex or Gemini chat: the CLI and environment its suggested replies are asked through (chat/suggest.ts). */
  oneShot?: { engine: SuggestEngine; executable: Executable; env: Record<string, string> };
  /** The person's last message and the reply's text so far, for a suggestion once it ends; the suggestion being asked for. */
  lastAsk?: string; lastReply?: string; suggesting?: { cancel(): void };
  /** What the chat is about (chat/topic.ts): the person's messages since it was last asked, their latest ones, and a one-shot run asking now. */
  untitled?: number; asks?: string[]; titling?: { cancel(): void };
  /** A chat's settings as started, its `ready` and the approvals still open: what a window that loaded again is given (replayChat). */
  config?: ChannelConfig; ready?: ChatEvent; effortLookup?: { model: string; level: Promise<string> }; open?: Map<string, ChatEvent>;
}
/**
 * The owner of the runs the host starts itself rather than for a window: bots' chats on the Bots page (docs/bots.md,
 * section 22). Window ids start at 1. Their events go to the window open now, a reload of the window does not stop them,
 * and they count against BOT_CHAT_LIMIT, never against the channels' MAX_CHANNELS.
 */
export const HOST_OWNER = 0;

/** What the window needs of a kept chat once its journal is replayed: its conversation and model, a refused change of permissions, its context window, and the approvals still open. */
/** `live`: starts hearing the chat; called once the window has the run, as it hands over output held since the journal at once. */
/** What a chat said of itself as it opened, with a model or effort it took since. */
const readyWith = (ready: ChatEvent, change: ModelChange): ChatEvent => { if (ready.type !== 'ready') return ready; const { effort: before, ...rest } = ready; const effort = change.effort === undefined ? before : effortLabel(change.effort); return { ...rest, ...(change.model ? { model: change.model } : {}), ...(effort ? { effort } : {}) }; };
interface Replayed { ready?: ChatEvent; permissions?: ChatEvent; contextWindow?: ChatEvent; commands?: ChatEvent; open: Map<string, ChatEvent>; live?: () => void }
/** What Needs you says for an approval or a question, cut where it is made, as for a terminal's prompt: a whole shell command can be kilobytes. */
/** How much each level lets an agent do without asking (Auto: Claude's classifier approves, so above Allow edits). */
export const LEVEL_RANK: Record<PermissionLevel, number> = { ask: 0, edits: 1, auto: 2, full: 3 };
const LEVEL_WORDS: Record<PermissionLevel, string> = { ask: 'Ask', edits: 'Allow edits', auto: 'Auto', full: 'Full access' };
/** How long a routine's cap waits for its message (a chat that must start first: sendWhenReady waits up to 2 minutes). */
export const TURN_CAP_MS = 5 * 60_000;
/** What a bot's chat needs of the host: both or neither, so that a host left with one of them does not compile. */
type BotHooks = { asks?: undefined; botLevel?: undefined } | {
  /** Whether this channel is a bot's chat or its routine's task: at Ask it really asks (realAsk). */ asks: (sessionId: string) => boolean;
  /** The level of the bot whose chat this is, as it is set now; null when it is none's. */ botLevel: (sessionId: string) => PermissionLevel | null };
/** A routine's cap on a chat (PtyManager.caps). `prior`: the cap a later routine's capTurn replaced, put back if that routine's message is not sent. */
interface TurnCap { level: PermissionLevel; marker: string; until: number; sent: boolean; runId?: string; table?: string; prior?: TurnCap;
  /** A turn from Discord: Ask is Claude's default mode, whatever the person's own (strictAsk); a chat that cannot is refused. */ strict?: boolean;
  /** A channel's message to a bot (docs/bots.md, section 26): nobody is asked. What it holds is allowed (allowedAlone), the rest declined, until the person writes in the chat themselves. */ alone?: readonly string[];
  /** The files that came with a message from Discord, which a Codex turn may print unasked. */ files?: readonly string[];
  /** The person wrote into such a turn: what it held (`alone`) is allowed still, and they are asked the rest, at its level. Empty: they are asked everything. */ joined?: readonly string[];
  /** Such a turn is over, but its cap holds until the next message: Claude can start a turn by itself (a command it left running ended), still on the agent's request. */ ended?: true }
/** How many ended caps a chat remembers (PtyManager.lateCaps); the oldest goes first. */
const LATE_CAPS = 20;
/**
 * Whether a Round Table is at rest, so a routine's hold on it ends (settleTable): closed, or done with the task: idle with
 * no message waiting and no task from Tasks still to start, and a hierarchy idle or done. A hierarchy stopped, needing the
 * person or with a plan to approve is not: an agent can stop it by itself (TASK BLOCKED, an answer Trace cannot read), and
 * the routine's task goes on once the person answers, still at the routine's level (owner's rule: a routine never gets more).
 */
export function atRest(table: RoundTableState | null) {
  if (!table) return true; if (table.phase !== 'idle') return false;
  const step = table.chain?.step; if (step !== undefined && step !== 'idle' && step !== 'done') return false;
  return table.waiting === undefined && !table.chain?.nextTasks?.length;
}
/** Whether a path is an ordinary file under `root`, where Trace keeps files sent for chats, and no link to another. */
const keptFile = (root: string, file: string) => { try { return path.isAbsolute(file) && withinFolder(file, root) && realpathSync(file) === file && statSync(file).isFile(); } catch { return false; } };
function askMessage(event: Extract<ChatEvent, { type: 'permission' }>) { const asked = askedQuestions(event.toolName, event.input)?.[0]; return cleanMessage(asked ? `Question: ${asked.question}` : `Approve ${event.toolName}${event.description ? `: ${event.description}` : ''}`); }
/** What a chat's request is: a question it asks, a plan to approve, or a tool to allow. */
const askKind = (event: Extract<ChatEvent, { type: 'permission' }>): AttentionKind => askedQuestions(event.toolName, event.input)?.length ? 'question' : event.toolName === 'ExitPlanMode' ? 'plan' : 'permission';
/**
 * Whether every file a command would print is an ordinary one that is really in the run's folder, links followed: one in it may lead out,
 * as on a branch someone else wrote. Names count from `from`, the folders the request says it runs in (from each, when it says more than one), else the run's own.
 */
const printable = (files: readonly string[], folder: string, from: readonly string[] = [folder]) => from.every((start) => files.every((name) => { const file = path.resolve(start, name); try { return withinFolder(file, folder) && statSync(file).isFile(); } catch { return false; } }));

export class PtyManager {
  private runs = new Map<string, ManagedRun>();
  /**
   * Bot routine turns (docs/bots.md, section 7): every message sent to the chat from when a routine's message is asked
   * for runs at no more than the routine level, until the turn of the message that holds `marker` (its first line)
   * ends, or the cap lapses unsent. The chat then goes back to the person's level. `runId`: the run that took that
   * message; if it ends first (Stop, a crash, a restart), so does the cap, or it would hold the person's next turn (finish).
   * `table`: the lead run of a Round Table the routine's message went to (capSeats); such a cap holds, for the lead and every
   * seat, until that table settles (settleTable), not until a turn ends or a time passes.
   */
  private caps = new Map<string, TurnCap>();
  /** Per chat, by marker: the caps that ended before their message was seen to go (rememberCap). */
  private lateCaps = new Map<string, Map<string, Pick<TurnCap, 'level' | 'strict' | 'alone'>>>();
  /**
   * Chats' output held while thumbnails are drawn (said, a resumed history), which yields between images: what the agents
   * say meanwhile goes out after the message or history it answers, in the order it came.
   */
  private queued = 0; private drawn: Promise<void> = Promise.resolve();
  /** Runs `step` at once, or (`draws`, or while earlier steps wait) after the steps before it, one at a time. */
  private inOrder(step: () => void | Promise<void>, draws = false): Promise<void> {
    if (!draws && !this.queued) { step(); return Promise.resolve(); }
    this.queued++; return this.drawn = this.drawn.then(step).catch(() => { this.dependencies.onEventError?.(); }).finally(() => { this.queued--; });
  }
  private pending = new Map<string, { owner: number; cancelled: boolean; cwd: string; nativeKey?: string; profileId?: string; engine?: string }>();
  private closing = false;
  private spawn: Spawn;
  private discover: typeof discoverEngine;
  private environment: () => Record<string, string> | Promise<Record<string, string>>;

  constructor(
    private emit: (owner: number, event: SessionEvent) => void,
    private dependencies: BotHooks & { onEventError?: () => void; /** A channel's program is about to be stopped: noted before anything is ended, so a Trace that ends mid-stop leaves where (host-health.json). */ onStopping?: (engine: string) => void; /** The person's safe commands setting (on unless false), for Gemini chats. */ safeActions?: () => boolean; onContextWindow?: (runId: string, size: number, used?: number) => void;stopDependencies?: StopDependencies; spawn?: Spawn; discover?: typeof discoverEngine; environment?: () => Record<string, string> | Promise<Record<string, string>>; profileEnvironment?: (base: Record<string, string>, id?: string, provider?: import('../../../shared/accounts').ProfileProvider) => Record<string, string>; onStarted?: (session: AgentRunningSession, config: AgentConfig, owner: number) => void; prepareLaunch?: (session: BuiltInRunningSession, config: CLIEngineConfig, info: EngineInfo, launch: { args: string[]; env: Record<string, string>; /** A Gemini CLI bot's instructions, which go in its chat's messages (AcpOptions.bot). */ instructions?: string }) => void;
      /**
       * Work an agent launch waits for before prepareLaunch (a project's shared memory brought up to date), started with
       * discovery. Its errors are ignored, and a launch waits at most `beforeLaunchMilliseconds` (default 3 s) for it.
       */
      beforeLaunch?: (cwd: string, config: AgentConfig) => Promise<unknown>; beforeLaunchMilliseconds?: number;
      /**
       * A custom agent's launch (docs/custom-agents.md), built by the host from its confirmed definition: the program,
       * arguments and environment, and the status signals to read. Throws a HubError the person can act on.
       */
      customLaunch?: (session: AgentRunningSession, config: CustomChannelConfig, env: Record<string, string>, prompt?: string) => Promise<{ file: string; args: string[]; env: Record<string, string>; status: AgentDefinition['status']; name: string; prompted?: boolean;
        /** A chat run (phase 2): how AcpStream drives the agent, and the level it starts at. */
        chat?: AcpAgent; level?: PermissionLevel }>;
      /** A custom agent's status signals, for a run taken up from the background runner. */
      customStatus?: (agentId: string) => AgentDefinition['status'] | null;
      /** Windows' sudo setting, for Terminal channels (tests replace it). */
      sudoMode?: () => Promise<number>;
      /** A launch that was prepared but did not start: what prepareLaunch set up for it is released. */
      abandonLaunch?: (session: AgentRunningSession) => void;
      /** Throws when a channel of this engine may not start now: its CLI is updating (agent-updates.ts). */
      refuseStart?: (engine: string) => void;
      /**
       * What a channel must start with whatever the window sent (a bot chat's Claude account: docs/bots.md, section 15.5),
       * and a stamp of how it was set up: a chat the runner kept with another stamp (launched before the bot changed) is
       * stopped and started again rather than taken up.
       */
      sandbox?: (owner: number, request: import('./agent-sandbox').SandboxRequest) => Promise<import('./agent-sandbox').SandboxProcess>;
      confirmCloud?: (owner: number, cwd: string, cloud: import('../../../shared/cloud-terminal').CloudTerminal, profile?: string) => Promise<boolean>;
      launchConfig?: (sessionId: string, config: ChannelConfig) => ChannelConfig;
      /** Throws (a HubError the person can act on) when a message may not be sent to this chat now: a paused bot's (docs/bots.md, section 21). Approvals and Stop are not asked. */
      refuseSend?: (sessionId: string) => void;
      /** What the agent is told with a chat's next message after Undo or Redo (undo-notes.ts); every thread shows the message without it. */
      undoNotes?: { with(sessionId: string, message: string): string; told(sessionId: string): void };
      launchStamp?: (sessionId: string, config: ChannelConfig) => string | undefined;
      /** A sign-in error with the account it is about (shared/accounts.ts nameAccount); any other as it is. */
      nameAccount?: (error: string, run: { engine: string; accountProfileId?: string }) => string;
      /** Runs just seated at a Round Table without a tile of their own (partner, reviewer, planner). */
      /** The seats' own copies of the project, where everyone at a Round Table does their part (repository/table-copies.ts). */ tableCopies?: NonNullable<TableHost['copies']>;
      onSeated?: (runIds: string[]) => void; /** The person declined an approval in a chat (a bot routine's run is then not clean: docs/bots.md, section 12). */ onDenied?: (sessionId: string) => void; onStall?: () => void; stallMilliseconds?: number; spawnChat?: Spawn; onChat?: (owner: number, envelope: ChatEnvelope) => void;
      /** Whether chats suggest the person's next message: Claude Code's own, and (`others`) one Trace asks for in Codex and Gemini chats. */
      /** `engines`: those used on this computer (Settings → Agents); a channel of one switched off asks for no suggestion. */
      suggestions?: () => { claude: boolean; others: boolean; engines?: Partial<Record<string, boolean>> };
      /** The tokens a suggestion Trace asked for used, by an id of its own: counted with the chat's run and in the day's totals (`conversation`: agy's, for Gemini). */
      onSuggestionUsage?: (runId: string, id: string, usage: SuggestionUsage, engine: SuggestEngine, conversation: string | null) => void;
      /** What a custom agent reported over ACP: its turn's tokens, or its session's cost so far. */
      onAgentUsage?: (runId: string, usage: Extract<ChatEvent, { type: 'agent-usage' }>) => void;
      /** Starts a suggestion run (tests replace it). */
      suggest?: typeof suggest;
      /** A Hermes chat's turn went out in its session (`running`), or its answer came: main keeps the list on disk (HermesTurnLedger). */
      hermesTurn?: (sessionId: string, running: boolean, profile?: string) => void;
      /** Stops these Hermes sessions' turns in its gateway (cancelHermesTurns); not waited for. */
      cancelHermes?: (sessionIds: string[], profile?: string) => void;
      /** Watches a Hermes chat's session in its gateway (watchHermesSession): its events go to the chat's AcpStream. */
      watchHermes?: (sessionId: string, listener: (type: string, payload: Record<string, unknown>) => void, profile?: string) => { close(): void };
      /** How long Stop waits for a custom agent's cancelled turn to end (CANCEL_WAIT_MS; tests shorten it). */
      turnEndMilliseconds?: number;
      /** A resumed chat's earlier messages, from the CLI's transcript; null when it cannot be read. */
      /** What a window that loaded again is given of a chat that ran on (replayChat): for that window only, never the other listeners of `onChat`. */
      defaultEffort?: (session: RunningSession, model: string) => Promise<string>;
      onReplay?: (owner: number, envelope: ChatEnvelope) => void;
      /** What a chat is about, for the window alone (titleFor); without it none is asked. `channelTitle`: the name its channel has now. */
      onTopic?: (owner: number, envelope: ChatEnvelope) => void; channelTitle?: (sessionId: string) => string | null;
      chatHistory?: (config: CLIEngineConfig) => Promise<Extract<ChatEvent, { type: 'history' }>> | Extract<ChatEvent, { type: 'history' }> | null;
      /** Small copies of the images of a message the person sent (chat/thumbnails.ts), for the `user` event that phones and linked computers show. */
      thumbnails?: (images: ChatImage[]) => Promise<string[]>;
      /** Keeps a file sent for a chat, and says where (chat/attachments.ts). */ saveAttachment?: (name: string, data: string) => Promise<string>; /** Where it keeps them. */ attachmentRoot?: string;
      /** The Gemini CLI conversation a run in `cwd` started at `since` (ms) wrote to, when agy did not print it. */
      geminiConversation?: (cwd: string, since: number, known: ReadonlySet<string>, profileId?: string) => string | null;
      /** The IDs of the conversations agy already had when a run started: none of them is that run's (tests replace it). */
      geminiKnown?: (profileId?: string) => string[];
      held?: HeldTerminals;
      /** Whether new Claude Code and Codex chats, and Gemini CLI bots', start in the background runner too (Preferences, off by default). */
      chatsHeld?: () => boolean;
      /** Windows: the runs started here (not in the runner) each go in a job object, so Stop ends what left their tree. */
      jobs?: RunJobs;
      /** A terminal the runner kept while Trace was closed was taken up again: what prepareLaunch set up for it is restored. */
      onAdopted?: (session: RunningSession, meta: HeldMeta, owner: number) => void;
      /** A plugin tile's program (plugins.ts), looked up by the plugin and tile the channel names. */
      pluginTile?: (plugin: { id: string; tile: string }) => { file: string; args: string[]; env: Record<string, string> } } = {},
  ) {
    this.spawn = dependencies.spawn ?? ((file, args, options) => nodePty().spawn(file, args, { ...options, ...conptyOptions() }));
    this.discover = dependencies.discover ?? discoverEngine;
    this.environment = dependencies.environment ?? freshHostEnvironment;
  }

  /** Waits for beforeLaunch, at most its time limit; never fails the launch. */
  private beforeLaunch(cwd: string, config: AgentConfig): Promise<void> {
    const work = this.dependencies.beforeLaunch; if (!work) return Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, this.dependencies.beforeLaunchMilliseconds ?? 3000); });
    let started: Promise<unknown>; try { started = work(cwd, config); } catch { started = Promise.resolve(); }
    return Promise.race([Promise.resolve(started).then(() => {}, () => {}), limit]).finally(() => clearTimeout(timer));
  }

  /** Tells the owning window that a run is waiting for the person, after the output that led to it, and for what (`kind`). */
  notifyAttention(runId: string, message: string, kind: AttentionKind) {
    const run = [...this.runs.values()].find((candidate) => candidate.session.runId === runId);
    if (!run || run.finished) return;
    run.screen?.asked(); this.unsettle(run);
    this.flush(run);
    this.send(run.owner, { type: 'attention', sessionId: run.session.sessionId, runId, message, kind, at: new Date().toISOString() });
    this.reportTurn(run);
  }

  /** Tells the owning window the CLI carried on, so a waiting prompt clears even if no keystroke came after it. */
  notifyResolved(runId: string, finished = false) {
    const run = [...this.runs.values()].find((candidate) => candidate.session.runId === runId);
    if (!run || run.finished) return;
    // One turn's end, told by its CLI and by the screen (or OSC 7501) as well, is told once.
    if (finished) { const now = Date.now(); if (run.turnEndAt && now - run.turnEndAt < 3000 && (run.workingAt ?? 0) < run.turnEndAt) return; run.turnEndAt = now; }
    this.send(run.owner, { type: 'answered', sessionId: run.session.sessionId, runId, at: new Date().toISOString(), ...(finished ? { finished: true as const } : {}) });
    this.reportTurn(run);
  }

  /**
   * Tells a terminal run's window when midTurn changes, so its tile is Working only while a turn is under way and Ready
   * between turns (1.72), from the same check phones are given as `ready` (RemoteServer.between): both show one state.
   * A chat channel's window follows its own chat events instead (chat-store, chatTurnOf).
   */
  private reportTurn(run: ManagedRun) {
    if (run.chat || run.finished) return;
    const open = this.midTurn(run.session.sessionId); if (open === Boolean(run.turnShown)) return;
    run.turnShown = open; this.flush(run);
    this.send(run.owner, { type: 'turn', sessionId: run.session.sessionId, runId: run.session.runId, open });
  }
  /**
   * Tells a window again where each of its terminal runs is in its turn, changed or not: a window that loaded (or
   * reloaded) knows nothing of it, and a run taken up from the runner may have been told before its `started`, which
   * resets it. Otherwise its tile and phones would wait for the next change to show Working or Ready.
   */
  resendTurns(owner: number, runs = this.active().filter((run) => run.owner === owner)) {
    for (const run of runs) {
      if (run.chat || run.finished || run.session.engine === 'shell') continue;
      run.turnShown = this.midTurn(run.session.sessionId); this.flush(run);
      this.send(run.owner, { type: 'turn', sessionId: run.session.sessionId, runId: run.session.runId, open: run.turnShown });
    }
  }

  /**
   * Tells the owning window a terminal run now writes to another conversation, so a restart resumes it and its history
   * shows it. Chat channels learn their conversation from the CLI's own stream instead.
   */
  notifyConversation(runId: string, conversationId: string) {
    const run = [...this.runs.values()].find((candidate) => candidate.session.runId === runId);
    if (!run || run.finished || run.chat || run.session.engine !== 'claude') return;
    this.send(run.owner, { type: 'conversation', sessionId: run.session.sessionId, runId, conversationId });
  }

  /**
   * Whether the run's own signals say its agent is mid-turn, so an Enter now starts no turn (Undo's turn-start snapshot,
   * TurnSnapshots.turnStarting): a chat's message not answered yet; a custom agent's turn not ended (one started with its
   * first request as arguments too); OSC 7501 working or asking; a Claude Code or Codex screen that showed it working
   * after the last turn's end (a terminal taken up from the runner mid-turn too).
   */
  midTurn(sessionId: string) {
    const run = this.runs.get(sessionId); if (!run || run.finished) return false;
    if (run.chat) return run.turnOpen === true;
    const said = run.gemini ?? run.status7501;
    return run.custom?.turnOpen === true || said?.last === 'working' || said?.last === 'blocked' || (run.workingAt ?? 0) > (run.turnEndAt ?? 0);
  }

  /** The most a running agent may do without asking, as it runs now (not as its channel is saved); Full access when Trace cannot tell. Null when it is not running. */
  levelOf(sessionId: string): PermissionLevel | null {
    const run = this.runs.get(sessionId); if (!run || run.finished) return null; if (!run.chat) return run.launchLevel ?? 'full';
    const now = run.chat.permissions(); return run.restoreLevel !== undefined && LEVEL_RANK[run.restoreLevel] > LEVEL_RANK[now] ? run.restoreLevel : now;
  }
  /** Runs still going, for the phone remote. */
  running(): (RunningSession & { cols: number; rows: number; title?: string })[] { return [...this.runs.values()].filter((run) => !run.finished).map((run) => ({ ...run.session, cols: run.pty.cols, rows: run.pty.rows, ...(run.title ? { title: run.title } : {}) })); }

  /**
   * Types a request into a terminal run and presses Enter, as the person would: a bracketed paste when the program asked
   * for one (Claude Code and Codex runs keep a screen that knows; for others, `bracketed` is what the window's terminal
   * saw), else as keys with a pause that grows with its length. In pieces of 16 KB at most, as the window wrote them
   * before: one write of a long request into Windows' pseudoconsole was never tried.
   */
  async submitRemote(reference: RunReference, text: string, bracketed = false) {
    const screen = this.runs.get(reference.sessionId)?.screen; if (screen) bracketed = screen.bracketedPaste;
    for (const piece of inputPieces(typedRequest(text, bracketed), 16 * 1024)) this.writeRemote(reference, piece);
    await new Promise((resolve) => setTimeout(resolve, submitDelay(text, bracketed)));
    this.writeRemote(reference, '\r');
  }
  /**
   * Input typed on a paired phone. It reaches the run by its reference rather than through the owning window, and tells
   * that window the person answered, so a waiting prompt clears on the desktop too. Only an Enter counts: an arrow or Tab
   * at an approval only moves its choice, and an `answered` lets held messages go (drafts.ts), whose Enter would answer it.
   * Answers without an Enter (a digit, y, Esc) are told by the CLI carrying on (notifyResolved), or by the screen once the
   * form it showed is gone (ScreenWatch `closed`): a key alone cannot say that, since a digit in a form of several
   * questions can move to the next one, and Codex's startup questions offer Esc as "back".
   */
  writeRemote(reference: RunReference, data: string) {
    const run = this.runs.get(reference.sessionId);
    if (!run || run.finished || run.session.runId !== reference.runId) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.');
    if (run.stopping) throw new HubError('SESSION_STOPPING', 'This channel is stopping.');
    if (run.chat) throw new HubError('CHAT_REMOTE', 'This is a chat channel: send messages and answers through the chat, not as typing.');
    if (suspendsAgent(run.session.engine, data)) return;
    try { run.pty.write(data); }
    catch { throw new HubError('WRITE_FAILED', 'Terminal input could not be delivered.'); }
    run.custom?.input(data); this.reportTurn(run);
    if (data.includes('\r') && isPersonInput(data)) this.send(run.owner, { type: 'answered', sessionId: run.session.sessionId, runId: run.session.runId, at: new Date().toISOString() });
  }

  /** A paired phone drawing a channel at its own size; the desktop takes its size back (see RemoteServer phone sizes). */
  resizeRemote(reference: RunReference, cols: number, rows: number) {
    const run = this.runs.get(reference.sessionId);
    if (!run || run.finished || run.session.runId !== reference.runId) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.');
    if (run.stopping) return;
    this.flush(run);
    this.resizePty(run, Math.min(500, Math.max(2, cols)), Math.min(300, Math.max(1, rows)));
  }

  /** A run whose process just ended cannot be resized; that is not an error, its exit event follows. */
  private resizePty(run: ManagedRun, cols: number, rows: number) {
    try { run.pty.resize(cols, rows); run.screen?.resize(cols, rows); run.custom?.resize(cols, rows); }
    catch { if (!ptyProcessEnded(run.pty)) throw new HubError('RESIZE_FAILED', 'The terminal could not be resized.'); }
  }

  private send(owner: number, event: SessionEvent) {
    try { this.emit(owner, event); }
    catch { try { this.dependencies.onEventError?.(); } catch { /* Reporting must not interrupt process cleanup. */ } }
  }

  /** Includes launches still starting in that folder (their folder is checked as given; it resolves the same way). */
  usesDirectory(directory: string): boolean { return [...this.runs.values()].some((run) => isWithinDirectory(directory, run.session.cwd)) || [...this.pending.values()].some((run) => isWithinDirectory(directory, run.cwd)); }

  /** Whether this channel runs in another folder than `directory`, links followed. */
  runsElsewhere(sessionId: string, directory: string): boolean { const run = this.runs.get(sessionId); return Boolean(run && !run.finished && canonical(run.session.cwd) !== canonical(directory)); }

  /** A run of this engine is running or starting (agent-updates.ts waits for none to be). */
  usesEngine(engine: string): boolean { return [...this.runs.values()].some((run) => !run.finished && run.session.engine === engine) || [...this.pending.values()].some((run) => run.engine === engine); }

  usesProfile(id: string): boolean { return [...this.runs.values()].some((run) => run.session.accountProfileId === id) || [...this.pending.values()].some((run) => run.profileId === id); }

  get hasSessions(): boolean { return this.active().length > 0 || this.pending.size > 0; }
  /**
   * Whether quitting leaves a run going in the background runner: a held run, except a chat at a Round Table, which stops
   * as a chat Trace runs itself does (its table's state between seats is not kept, so it opens again from its saved table),
   * and one held at a channel's message's level, as no cap outlives a restart: it starts again at its own.
   */
  /** Whether a chat takes another model or effort while it runs, for the phone's and a linked computer's settings. */
  takesModel(sessionId: string): boolean { const run = this.runs.get(sessionId); return Boolean(run?.chat?.setModel && !run.finished && run.session.engine !== 'custom' && !this.leadsTableOrSeat(run.session.runId)); }
  private keeps(run: ManagedRun) {
    let cap = run.chat && this.caps.get(run.session.sessionId); while (cap && !(cap.sent && (cap.alone || cap.joined))) cap = cap.prior;
    return run.held === true && !(run.chat && (this.leadsTableOrSeat(run.session.runId) || cap));
  }
  /** Channels in the background runner, which keep running when Trace quits (unless stopped); a start still on its way may become one. */
  /**
   * Chat channels cut off in the middle of a reply if Trace quit now (T3 Code's restart continuation, 2026-12-03): the
   * next start sends each one a message to go on. Not one waiting for the person (an approval or a question), one they
   * stopped, or one at a Round Table (its table drives its seats).
   */
  interrupted(): string[] {
    return [...this.runs.values()].filter((run) => run.chat && !run.side && !run.finished && !run.stopping && run.turnOpen === true && run.stopped !== true && run.chat.awaiting?.() !== true && !this.leadsTableOrSeat(run.session.runId)).map((run) => run.session.sessionId);
  }
  /**
   * What holds an update back: every run, or with `keepsTerminals` (Windows' background runner) only those outside it.
   * A chat whose record the runner has dropped (ChatTape.lost) is not one it can be taken up from, so it counts as stopping.
   * With `chatsResume` (Preferences → start channels again, on by default) a chat does not: quitting stops it, and the
   * updated Trace starts it again on its conversation (and has one cut off mid-reply go on). A Round Table still does:
   * what its table was doing between seats is not saved.
   */
  updateImpact(keepsTerminals: boolean, chatsResume: boolean) {
    return [...this.runs.values()].filter(r => !r.finished).map(run => ({ ...run.session,
      update: keepsTerminals && this.keeps(run) && !run.tape?.lost ? 'Keeps running' :
        chatsResume && run.chat && !this.leadsTableOrSeat(run.session.runId) ? 'Stops and resumes conversation' : 'Blocks restart' }));
  }
  blocksUpdate(keepsTerminals: boolean, chatsResume: boolean): boolean { return this.updateBlockers(keepsTerminals, chatsResume).length > 0; }
  /** The channels that hold it, by these rules, so the person is told which (updates/update-holds.ts); one still starting always does. */
  updateBlockers(keepsTerminals: boolean, chatsResume: boolean): { sessionId: string; starting: boolean }[] {
    const running = [...this.runs.values()].filter((run) => !(keepsTerminals && this.keeps(run) && !run.tape?.lost) && !(chatsResume && run.chat && !this.leadsTableOrSeat(run.session.runId))).map((run) => run.session.sessionId);
    return [...running.map((sessionId) => ({ sessionId, starting: false })), ...[...this.pending.keys()].filter((sessionId) => !running.includes(sessionId)).map((sessionId) => ({ sessionId, starting: true }))];
  }
  private leadsTableOrSeat(runId: string) { return this.tables.isSeated(runId) || this.tables.leads(runId) || this.chains.isSeated(runId) || this.chains.has(runId); }
  get hasHeldSessions(): boolean { return [...this.runs.values()].some((run) => this.keeps(run) && !run.finished) || this.pending.size > 0; }
  /** How many channels quitting leaves running in the background runner, for a linked computer asking to restart or update this one. */
  get heldCount(): number { return [...this.runs.values()].filter((run) => this.keeps(run) && !run.finished).length; }
  /** Every process still running, whichever window owns it: what quitting would leave behind. */
  processIds(): number[] { return this.active().map((run) => run.session.pid); }
  /**
   * Undoes dispose() when the person cancels quitting (Keep Trace open), so channels can start again, and the held runs
   * it left running are the channels' again: they were never let go of (the runner connection closes only once the quit is final).
   */
  reopen() { this.closing = false; for (const run of this.runs.values()) run.released = false; }
  ownedProcessIds(owner: number): number[] { return this.active().filter((run) => run.owner === owner).map((run) => run.session.pid); }
  /** Runs Trace still answers for: all but held runs a quit left running (released). */
  private active() { return [...this.runs.values()].filter((run) => !run.released); }

  async start(owner: number, payload: unknown): Promise<RunningSession> {
    const parsed = startSessionSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_REQUEST', parsed.error.issues.map((issue) => issue.message).join(' '));
    const request = { ...parsed.data, config: this.dependencies.launchConfig?.(parsed.data.sessionId, parsed.data.config) ?? parsed.data.config };
    const cloud = request.cloud; const isolated = request.docker;
    if (isolated && (cloud || owner === HOST_OWNER || !this.dependencies.sandbox || !isBuiltInAgent(request.config)
      || isChatRun(request.config) || request.config.resumeId || isSideConfig(request.config) || request.firstRequest))
      throw new HubError('SANDBOX_CHANNEL', 'Use a fresh built-in desktop terminal channel for Docker.');
    if (cloud && (owner === HOST_OWNER || !this.dependencies.confirmCloud || !isBuiltInAgent(request.config) || request.config.engine !== cloud.engine
      || isChatRun(request.config) || request.config.resumeId || isSideConfig(request.config) || request.firstRequest)) {
      throw new HubError('CLOUD_CHANNEL', 'Use a fresh desktop terminal channel for this provider to start a cloud session.');
    }
    // A cloud session goes on here only in a new Claude Code chat of the person's own: its copy becomes that chat's conversation.
    if (request.teleport && (cloud || isolated || owner === HOST_OWNER || request.config.engine !== 'claude' || !isChatRun(request.config) || request.config.resumeId || request.config.forkOf || isSideConfig(request.config) || request.firstRequest))
      throw new HubError('CLOUD_CHANNEL', 'Use a new Claude Code chat to go on with a cloud session.');
    // What the host changed is sent back with `started`, so the window's saved config is no longer stale (a bot chat's account).
    const sentConfig = parsed.data.config as { accountProfileId?: string; resumeId?: string }; const usedConfig = request.config as { accountProfileId?: string; resumeId?: string };
    const imposed = request.config !== parsed.data.config && (sentConfig.accountProfileId !== usedConfig.accountProfileId || sentConfig.resumeId !== usedConfig.resumeId) ? { ...(usedConfig.accountProfileId ? { accountProfileId: usedConfig.accountProfileId } : {}), ...(usedConfig.resumeId ? { resumeId: usedConfig.resumeId } : {}) } : undefined;
    if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
    if (this.runs.has(request.sessionId) || this.pending.has(request.sessionId)) throw new HubError('ALREADY_RUNNING', 'This channel is already starting or running.');
    // Bots' chats the host runs have their own allowance beside the channels' (docs/bots.md, section 22), so neither starves the other.
    const hostRun = owner === HOST_OWNER; const counted = [...this.runs.values(), ...this.pending.values()].filter((run) => (run.owner === HOST_OWNER) === hostRun).length;
    if (hostRun && counted >= BOT_CHAT_LIMIT) throw new HubError('BOT_CHAT_LIMIT', `At most ${BOT_CHAT_LIMIT} bots’ chats run at once. Trace stops one with nothing to do, or waits for one to finish.`);
    if (!hostRun && counted >= MAX_CHANNELS) throw new HubError('SESSION_LIMIT', `At most ${MAX_CHANNELS} CLI processes can run simultaneously.`);
    const profileId = request.config.engine === 'shell' ? undefined : request.config.accountProfileId;
    const resumeId = isAgentConfig(request.config) ? request.config.resumeId : undefined;
    const nativeKey = cloud && 'session' in cloud && cloud.session ? `cloud:${cloud.engine}:${profileId ?? 'default'}:${cloud.session}` : resumeId ? `${request.config.engine}:${profileId ?? 'default'}:${resumeId}` : undefined;
    if (nativeKey && ([...this.runs.values()].some((run) => run.nativeKey === nativeKey) || [...this.pending.values()].some((run) => run.nativeKey === nativeKey))) throw new HubError('RESUME_BUSY', 'This conversation is already running or starting in another tile.');
    // In the same turn as the reservation below, so an agent update either sees this start or refuses it.
    this.dependencies.refuseStart?.(request.config.engine);
    const reservation = { owner, cancelled: false, cwd: request.cwd, profileId, nativeKey, engine: request.config.engine };
    let sandbox: ManagedRun['sandbox'];
    let prepared: AgentRunningSession | null = null;
    this.pending.set(request.sessionId, reservation);
    try {
      // The channel's terminal kept running in the background runner while Trace was closed: it is taken up, not started.
      const kept = await this.dependencies.held?.take(request.sessionId).catch(() => null) ?? null;
      /** Why a chat the runner kept could not be taken up (it was stopped, and starts again below on its conversation). */
      let notice: string | null = null;
      if (kept) {
        if (cloud || isolated) {
          this.dependencies.held?.giveBack?.(request.sessionId);
          throw new HubError('CLOUD_BUSY', 'This terminal is still running in the background. Reconnect or use a new channel.');
        }
        // Cancelled meanwhile (the window closed, Trace quitting): the terminal goes back to the runner, still running, so
        // the next start (or the next Trace) takes it up rather than run unseen beside a second copy.
        if (reservation.cancelled || this.closing) { this.dependencies.held?.giveBack?.(request.sessionId); throw new HubError('START_CANCELLED', 'Starting the channel was cancelled.'); }
        const stale = Boolean(this.dependencies.launchStamp) && kept.meta.launchStamp !== this.dependencies.launchStamp!(request.sessionId, request.config);
        if (stale) { await this.discard(kept.pty); notice = 'Its settings changed while it ran on its own, so it started again on the new ones.'; }
        else if (kept.journal === undefined) return this.adopt(owner, kept);
        // A chat: taken up by replaying its journal, or else stopped, and started again on its conversation as after a quit.
        if (!stale) { const taken = await this.adoptChat(owner, kept); if (typeof taken !== 'string') return taken; notice = taken; }
        if (reservation.cancelled || this.closing) throw new HubError('START_CANCELLED', 'Starting the channel was cancelled.');
      }
      if (!path.isAbsolute(request.cwd)) throw new HubError('INVALID_DIRECTORY', 'Choose an absolute local working folder.');
      let cwd: string;
      try {
        cwd = await realpath(request.cwd);
        if (!(await stat(cwd)).isDirectory()) throw new Error('Not a directory');
      } catch { throw new HubError('INVALID_DIRECTORY', 'The working folder does not exist or is not accessible.'); }
      const baseEnvironment = await this.environment();
      let file: string; let args: string[]; let env: Record<string, string>; let session: RunningSession; let level: PermissionLevel = 'ask'; let customStatus: AgentDefinition['status'] | null = null; let prompted = false; let instructions: string | undefined; let oneShot: ManagedRun['oneShot'];
      let agentName: string | undefined; let acp: AcpAgent | undefined;
      // A chat run: Claude Code or Codex in structured mode, or an agent protocol (ACP) server: Gemini's, or a custom agent's.
      const chat = isChatRun(request.config);
      if (isolated && isBuiltInAgent(request.config)) {
        if (reservation.cancelled || this.closing) throw new HubError('START_CANCELLED', 'The channel was cancelled.');
        sandbox = await this.dependencies.sandbox!(owner, { engine: request.config.engine, cwd, action: isolated });
        ({ file, args, env } = sandbox);
        session = { sessionId: request.sessionId, runId: randomUUID(), engine: request.config.engine, pid: 0, cwd, docker: true };
      } else if (request.config.engine === 'custom') {
        // A custom agent: the host builds its launch from the confirmed definition; no discovery, flags or telemetry of a built-in CLI.
        if (!this.dependencies.customLaunch) throw new HubError('CUSTOM_AGENTS', 'Custom agents are unavailable: Trace’s storage could not be opened.');
        const ready = this.beforeLaunch(cwd, request.config);
        if (profileId && (request.config.agentId !== HERMES_ID || !this.dependencies.profileEnvironment)) throw new HubError('PROFILE_NOT_FOUND', 'This agent cannot use that account.');
        const agent: AgentRunningSession = { sessionId: request.sessionId, runId: randomUUID(), engine: 'custom', pid: 0, cwd, ...(profileId ? { accountProfileId: profileId } : {}) };
        await ready; prepared = agent;
        const launch = await this.dependencies.customLaunch(agent, request.config, profileId ? this.dependencies.profileEnvironment!(baseEnvironment, profileId, 'hermes') : baseEnvironment, request.firstRequest);
        if (reservation.cancelled || this.closing) throw new HubError('START_CANCELLED', 'Starting the channel was cancelled.');
        session = agent; customStatus = launch.status; file = launch.file; args = launch.args; agentName = launch.name; acp = launch.chat; prompted = !chat && launch.prompted === true;
        if (chat && !acp) throw new HubError('AGENT_NO_CHAT', `${launch.name} can’t run as a chat: its definition has no acp arguments.`);
        if (chat) level = launch.level ?? 'ask';
        env = { ...(profileId ? this.dependencies.profileEnvironment!(launch.env, profileId, 'hermes') : launch.env), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
        // Hermes Agent's chat (docs/hermes.md) gets suggested replies from its one-shot mode, as Codex and Gemini from theirs (its program: the chat's arguments without `acp`); never its side questions.
        if (chat && request.config.agentId === HERMES_ID && !isSideConfig(request.config) && args.at(-1) === 'acp') oneShot = { engine: 'hermes', executable: { file, prefixArgs: args.slice(0, -1), extraEnv: {}, displayPath: file }, env };
      } else if (request.config.engine === 'shell') {
        // A plain terminal: no agent discovery, flags, rules, usage or memory, and its output is not recorded.
        const sudo = process.platform === 'win32' && existsSync(windowsSudoPath(baseEnvironment)) ? await (this.dependencies.sudoMode ?? windowsSudoMode)() : 0;
        // A plugin tile runs its plugin's program, looked up here, never named by the window.
        const plugin = request.config.plugin;
        if (plugin && !this.dependencies.pluginTile) throw new HubError('PLUGIN_TILE', 'Plugin tiles are unavailable.');
        const program = plugin ? this.dependencies.pluginTile!(plugin) : shellProgram(baseEnvironment, process.platform, existsSync, () => sudo);
        if (reservation.cancelled || this.closing) throw new HubError('START_CANCELLED', 'Starting the channel was cancelled.');
        session = { sessionId: request.sessionId, runId: randomUUID(), engine: 'shell', pid: 0, cwd };
        ({ file, args } = program); env = { ...('env' in program ? program.env : baseEnvironment), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
      } else {
        const profileEnvironment = this.dependencies.profileEnvironment;
        if (profileId && !profileEnvironment) throw new HubError('PROFILE_STORAGE', 'Account profile storage is unavailable.');
        const discoveryEnvironment = profileEnvironment ? profileEnvironment(baseEnvironment, profileId, request.config.engine) : baseEnvironment;
        const ready = cloud ? undefined : this.beforeLaunch(cwd, request.config);
        // The sign-in probes are needed only to refuse a named profile that is not connected.
        const engine = await this.discover(request.config.engine, discoveryEnvironment, { authentication: Boolean(profileId) }); if (!cloud) level = launchedLevel(request.config, engine.info);
        if (profileId && engine.info.available && engine.info.authentication?.state !== 'authenticated') throw new HubError('PROFILE_LOGIN_REQUIRED', engine.info.authentication?.message === AUTH_TIMED_OUT ? 'The CLI did not report this profile’s sign-in in time. Try again.' : 'Connect this account profile in Accounts & connections before starting. If its login status is unverified, update the CLI and reconnect.');
        await ready;
        // A Codex chat is the app server; its model, reasoning and resumed thread go in its protocol, not on the command line.
        const codexChat = chat && request.config.engine === 'codex'; const geminiSeat = chat && request.config.engine === 'gemini';
        const launch: { args: string[]; env: Record<string, string>; instructions?: string } = cloud ? { args: cloudArguments(cloud, engine.info), env: {} } : codexChat ? { args: [] as string[], env: {} as Record<string, string> } : geminiSeat ? buildGeminiSeatLaunch(engine.info) : buildLaunch(request.config, engine.info);
        // First, as --mcp-config must stay last (AGENTS.md, rule 4).
        if (request.teleport) { if (!engine.info.supportsCloud) throw new HubError('CLOUD_UNAVAILABLE', 'This version of Claude Code has no cloud sessions. Update it, then try again.'); launch.args.unshift('--teleport', request.teleport); }
        if (!engine.executable) throw new HubError('ENGINE_UNAVAILABLE', 'The CLI executable is unavailable.');
        if (reservation.cancelled || this.closing) throw new HubError('START_CANCELLED', 'Starting the channel was cancelled.');
        const agent: BuiltInRunningSession = { sessionId: request.sessionId, runId: randomUUID(), engine: request.config.engine, pid: 0, cwd, ...(profileId ? { accountProfileId: profileId } : {}), ...(imposed ? { imposed } : {}) };
        if (cloud) {
          if (!await this.dependencies.confirmCloud!(owner, cwd, cloud, profileId) || reservation.cancelled || this.closing) throw new HubError('START_CANCELLED', 'The cloud terminal was cancelled.');
          agent.cloud = true;
        } else {
          if (request.teleport) agent.teleport = true;
          prepared = agent; this.dependencies.prepareLaunch?.(agent, request.config, engine.info, launch);
        }
        session = agent; instructions = launch.instructions;
        const mergedEnvironment = { ...discoveryEnvironment, ...engine.executable.extraEnv, ...launch.env };
        env = { ...(profileEnvironment ? profileEnvironment(mergedEnvironment, profileId, request.config.engine) : mergedEnvironment), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
        file = engine.executable.file; args = [...engine.executable.prefixArgs, ...(codexChat ? ['app-server', ...(engine.info.supportsConfig && !('forkOf' in request.config && request.config.forkOf) ? ['--config', 'features.default_mode_request_user_input=true'] : [])] : geminiSeat ? [] : chat ? CHAT_ARGS : []), ...launch.args];
        if (codexChat || geminiSeat) oneShot = { engine: request.config.engine as SuggestEngine, executable: engine.executable, env };
      }
      let pty: IPty; const options: IPtyForkOptions = { name: 'xterm-256color', cwd: sandbox?.cwd ?? cwd, cols: request.cols, rows: request.rows, env };
      // A terminal run starts in the background runner when there is one; without it (it failed to start), here.
      // A Gemini terminal's start is kept with it, so a Trace that takes it up again still finds the conversation it wrote (adopt).
      const since = Date.now(); const geminiTerminal = session.engine === 'gemini' && !chat && !cloud && !isolated;
      const codex: Omit<CodexThreadOptions, 'ids'> | undefined = chat && request.config.engine === 'codex' ? { approvalScope: session.runId, cwd, model: request.config.model, reasoningEffort: request.config.reasoningEffort, ...(request.config.resumeId ? { resumeId: request.config.resumeId } : {}), ...(request.config.forkOf ? { forkOf: request.config.forkOf } : {}), permissions: level } : undefined;
      const gemini: GeminiChat | undefined = chat && request.config.engine === 'gemini' ? { cwd, model: request.config.model, ...(request.config.resumeId ? { resumeId: request.config.resumeId } : {}), ...(instructions ? { bot: { instructions } } : {}), safeCommands: this.dependencies.safeActions?.() !== false } : undefined;
      // A Claude Code or Codex chat, or a Gemini CLI bot's, starts there too when the person turned that on
      // (docs/background-runner.md, section 10); not a side chat, which has no channel of its own. Other Gemini chats (mostly
      // Round Table seats) and custom agents' are not kept.
      const keptChat: HeldChat | null = chat && (session.engine === 'claude' || session.engine === 'codex' || gemini?.bot) && !isSideConfig(request.config) && this.dependencies.held?.spawnChat && this.dependencies.chatsHeld?.() === true ? { seed: randomUUID(), level, ...(codex ? { codex } : {}), ...(gemini ? { gemini } : {}) } : null;
      const stamp = this.dependencies.launchStamp?.(request.sessionId, request.config);
      const meta: HeldMeta = { session: { ...session }, ...(nativeKey ? { nativeKey } : {}), config: request.config, ...(stamp ? { launchStamp: stamp } : {}) };
      const held = !isolated && !cloud && !chat && this.dependencies.held ? await this.dependencies.held.spawn(file, args, options, { ...meta, ...(geminiTerminal ? { geminiSince: since } : {}) }).catch(() => null)
        : keptChat ? await this.dependencies.held!.spawnChat!(file, args, options, { ...meta, chat: keptChat }).catch(() => null) : null;
      if (reservation.cancelled || this.closing) { if (held) try { held.kill(); } catch { /* Gone. */ } throw new HubError('START_CANCELLED', 'Starting the channel was cancelled.'); }
      try {
        pty = held ?? (chat ? this.dependencies.spawnChat ?? spawnChatProcess : this.spawn)(file, args, options);
      } catch (error) { throw new HubError('PTY_START_FAILED', `The terminal process could not start (${String((error as Error).message ?? error).split('\n')[0].slice(0, 200)}). Run npm run rebuild:native, then verify the CLI runs in your system terminal.`); }
      session.pid = pty.pid;
      let resolveExit!: () => void;
      const exit = new Promise<void>((resolve) => { resolveExit = resolve; });
      const run: ManagedRun = { owner, session, pty, nativeKey, outputTail: '', pendingData: '', exit, resolveExit, stopping: null, finished: false, unacked: 0, paused: false, launchLevel: cloud ? permissionLevel(request.config) : level, ...(stamp ? { stamp } : {}), ...(session.engine === 'codex' ? { osc: new OscNotifications() } : {}), ...(geminiTerminal ? { gemini: { reader: new GeminiStatusReader(), last: null, since, known: this.geminiKnown(session.accountProfileId) } } : {}), ...(session.engine !== 'gemini' && session.engine !== 'shell' && !chat ? { status7501: { reader: new GeminiStatusReader(), last: null } } : {}) };
      if (sandbox) run.sandbox = sandbox;
      // After `meta`, so a later Trace that takes this run up is not told it was started again.
      if (notice && chat) session.restarted = true;
      if (held) run.held = true; else if (this.dependencies.jobs) { run.job = true; void this.dependencies.jobs.add(pty.pid); }
      if (request.config.engine === 'custom') { run.agentName = agentName; run.agentId = request.config.agentId; if (!chat) run.custom = this.customReader(run, customStatus, request.cols, request.rows); }
      // The first request went in as arguments: the agent's first turn is under way without an Enter, and is not typed again.
      if (prompted) { run.custom?.begin(); session.prompted = true; }
      this.runs.set(request.sessionId, run); prepared = null; if (chat) run.config = request.config;
      if (isSideConfig(request.config)) run.side = true;
      if (oneShot) run.oneShot = oneShot;
      // A new conversation has no last reply: an Undo its agent was never told of is not said to it.
      if (chat && !resumeId) this.dependencies.undoNotes?.told(session.sessionId);
      if (chat) this.attachChat(run, pty as ChatProcess, codex ? { codex } : gemini ? { gemini } : request.config.engine === 'custom' && acp ? { acp: { cwd, model: request.config.model, ...(request.config.resumeId ? { resumeId: request.config.resumeId } : {}), ...(request.config.forkOf ? { forkOf: request.config.forkOf } : {}), agent: acp } } : {}, level, held && keptChat ? { seed: keptChat.seed, pty: held as unknown as NotedChat } : undefined);
      else this.watchTerminal(run);
      // A side question is asked in Claude's plan mode (Codex's read-only sandbox), whatever the channel's permissions: it must not change the files the conversation it came from is working on.
      if (run.side) run.chat?.setReadOnly(true);
      pty.onExit(({ exitCode, signal }) => this.finish(run, exitCode, signal));
      if (isAgentConfig(request.config)) this.dependencies.onStarted?.(session as AgentRunningSession, request.config, owner);
      this.send(owner, { type: 'started', ...session });
      const config = request.config;
      // Gemini replays a conversation itself as it opens it (AcpStream `replay`): read from its file too, it would be told twice.
      if (chat && isBuiltInAgent(config) && config.engine !== 'gemini' && config.resumeId) await this.inOrder(async () => {
        let history: Extract<ChatEvent, { type: 'history' }> | null = null; try { history = await this.dependencies.chatHistory?.(config) ?? null; } catch { /* Shown without its earlier messages. */ }
        if (history) try { this.dependencies.onChat?.(owner, { sessionId: session.sessionId, runId: session.runId, event: history }); } catch { this.dependencies.onEventError?.(); }
      }, true);
      if (notice) try { this.dependencies.onChat?.(owner, { sessionId: session.sessionId, runId: session.runId, event: { type: 'notice', text: notice } }); } catch { this.dependencies.onEventError?.(); }
      return session;
    } catch (error) {
      if (sandbox) await sandbox.dispose();
      if (prepared) try { this.dependencies.abandonLaunch?.(prepared); } catch { /* Released at exit or restart. */ }
      throw error;
    } finally {
      if (this.pending.get(request.sessionId) === reservation) this.pending.delete(request.sessionId);
    }
  }

  /**
   * A terminal the background runner kept running while Trace was closed, for the channel now starting: it gets the
   * same watching as a new run, and its tile is drawn from the output the runner kept (sent as a replay, not saved again).
   */
  private adopt(owner: number, held: { pty: IPty; meta: HeldMeta; tail: string }): RunningSession {
    const session: RunningSession = { ...held.meta.session, pid: held.pty.pid };
    // Gemini: the conversations agy has now include the one this run wrote, so they are not taken as others'. It is looked
    // for among those changed since the run's own start (kept with it); one kept by an older Trace has none, as before.
    const geminiSince = typeof held.meta.geminiSince === 'number' ? held.meta.geminiSince : null;
    let resolveExit!: () => void; const exit = new Promise<void>((resolve) => { resolveExit = resolve; });
    const run: ManagedRun = { owner, session, pty: held.pty, ...(held.meta.config ? { launchLevel: permissionLevel(held.meta.config) } : {}), ...(held.meta.nativeKey ? { nativeKey: held.meta.nativeKey } : {}), outputTail: held.tail.slice(-OUTPUT_TAIL), pendingData: '', exit, resolveExit, stopping: null, finished: false, unacked: 0, paused: false, ...(session.engine === 'codex' ? { osc: new OscNotifications() } : {}), ...(session.engine === 'gemini' ? { gemini: { reader: new GeminiStatusReader(), last: null, since: geminiSince ?? Date.now(), known: geminiSince === null ? this.geminiKnown(session.accountProfileId) : new Set<string>() } } : {}), ...(session.engine !== 'gemini' && session.engine !== 'shell' ? { status7501: { reader: new GeminiStatusReader(), last: null } } : {}) };
    run.held = true; this.runs.set(session.sessionId, run);
    if (held.meta.config.engine === 'custom') { let status: AgentDefinition['status'] | null = null; try { status = this.dependencies.customStatus?.(held.meta.config.agentId) ?? null; } catch { /* Read without signals. */ } run.custom = this.customReader(run, status, held.pty.cols, held.pty.rows); }
    this.watchTerminal(run); held.pty.onExit(({ exitCode, signal }) => this.finish(run, exitCode, signal));
    // The screen as it is now, read from the kept output, and its title.
    run.screen?.write(held.tail); for (const match of held.tail.matchAll(TITLE)) run.title = match[1];
    try { this.dependencies.onAdopted?.(session, held.meta, owner); } catch { this.dependencies.onEventError?.(); }
    this.send(owner, { type: 'started', ...session });
    for (let offset = 0; offset < held.tail.length; offset += 16 * 1024) this.send(owner, { type: 'data', sessionId: session.sessionId, runId: session.runId, data: held.tail.slice(offset, offset + 16 * 1024), replay: true });
    this.resendTurns(owner, [run]);
    return session;
  }

  /** A terminal run's output: to the window in batches, and read for its title, approvals and status. */
  private watchTerminal(run: ManagedRun) {
    const { pty, session } = run;
    pty.onData((data) => {
      if (run.finished) return;
      run.outputTail = (run.outputTail + data).slice(-OUTPUT_TAIL);
      run.screen?.write(data);
      if (data.includes('\x1b]')) for (const match of data.matchAll(TITLE)) run.title = match[1];
      run.pendingData += data;
      if (run.pendingData.length >= 32 * 1024) this.flush(run);
      else if (!run.flushTimer) run.flushTimer = setTimeout(() => this.flush(run), 16);
      if (run.osc) for (const message of run.osc.push(data)) { if (codexApproval(message)) this.notifyAttention(run.session.runId, message, 'permission'); else this.notifyResolved(run.session.runId, true); }
      if (run.gemini) for (const status of run.gemini.reader.push(data)) this.geminiStatus(run, status);
      if (run.status7501) for (const status of run.status7501.reader.push(data)) this.agentStatus(run, run.status7501, status);
      run.custom?.push(data);
      this.reportTurn(run);
    });
    // The background runner skipped output Trace fell behind on (RunnerPty.onRedraw, with the whole kept output): the
    // tile is reset and drawn again from it, as a replay (the skipped part is not saved: it never reached Trace).
    (pty as Partial<Redrawable>).onRedraw?.((kept) => {
      if (run.finished) return;
      this.flush(run); const data = '\x1bc' + kept; run.outputTail = kept.slice(-OUTPUT_TAIL); run.screen?.write(data);
      for (let offset = 0; offset < data.length; offset += 16 * 1024) this.send(run.owner, { type: 'data', sessionId: session.sessionId, runId: session.runId, data: data.slice(offset, offset + 16 * 1024), replay: true });
    });
    // Claude Code and Codex terminals: their screen is read too, to catch an approval their own signal missed and to
    // clear a "needs you" once they work again (rules after herdr's), or once the form they showed is gone (declined).
    if ((session.engine === 'claude' || session.engine === 'codex') && !process.env.CODING_HUB_NO_SCREEN_STATE) run.screen = new ScreenReader(session.engine, pty.cols, pty.rows, () => run.title ?? '', (change, message) => {
      if (run.finished) return;
      if (change === 'working' || change === 'resolved') { run.workingAt = Date.now(); this.unsettle(run); this.reportTurn(run); }
      if (change === 'resolved') { this.notifyResolved(run.session.runId); return; }
      // A form declined, the idle box back: answered, and the turn ends once the run stays quiet (settledTurn), so the
      // next Enter starts a turn and Undo takes its snapshot (midTurn).
      if (change === 'closed') { this.notifyResolved(run.session.runId); this.settledTurn(run); return; }
      if (change === 'working') return;
      if (change === 'settled') { this.settledTurn(run); return; }
      this.unsettle(run); this.flush(run); this.send(run.owner, { type: 'attention', sessionId: run.session.sessionId, runId: run.session.runId, message: message ?? 'Waiting for your answer', kind: 'screen', at: new Date().toISOString() });
    });
  }

  /**
   * A chat run: Claude's messages become chat events for the owning window. An approval request also marks the channel
   * as waiting (status bar, notices, phone alerts), and its answer clears that, as for a terminal prompt.
   */
  /** Display-only fallback. Never write metadata requests or their responses to a kept chat's journal. */
  private rememberReady(run: ManagedRun, event: ChatEvent) {
    run.ready = event;
    const read = this.dependencies.defaultEffort;
    if (!read || event.type !== 'ready' || event.effort || !event.model || run.side || run.oneShot) return;
    const engine = run.session.engine;
    if (engine === 'claude' ? !run.held || (run.config?.engine === 'claude' && run.config.effort) : engine !== 'codex' || (run.config?.engine === 'codex' && run.config.reasoningEffort)) return;
    const { sessionId, runId } = run.session;
    if (run.effortLookup?.model !== event.model) {
      run.effortLookup = { model: event.model, level: read(run.session, event.model).catch(() => '') };
    }
    void run.effortLookup.level.then(level => {
      if (!level || run.finished || this.runs.get(sessionId) !== run || run.ready !== event) return;
      run.ready = { ...event, effort: level + ' (default)' };
      this.dependencies.onReplay?.(run.owner, { sessionId, runId, event: run.ready });
    }).catch(() => { /* The channel keeps working when metadata is unavailable. */ });
  }

  /**
   * `kept`: a chat in the background runner, whose stream's ids come from its seed and whose every action is noted in its
   * journal (chat-tape.ts). `journal`: such a chat taken up again; it is replayed instead of started, and the result is
   * what the window needs (Replayed), or why it could not be (ReplayFailure). Otherwise null.
   */
  private attachChat(run: ManagedRun, child: ChatProcess, protocol: { codex?: CodexThreadOptions; gemini?: GeminiChat; acp?: { cwd: string; model: string; resumeId?: string; forkOf?: string; agent: AcpAgent } }, permissions: PermissionLevel, kept?: { seed: string; pty: NotedChat }, journal?: JournalEntry[]): Replayed | ReplayFailure | null {
    const { sessionId, runId } = run.session;
    const ids = kept ? seededIds(kept.seed) : undefined;
    // What the window needs again once the chat is taken up, for a checkpoint: only with no turn, table or lowered permissions of Trace's own under way.
    let shown: Omit<Replayed, 'open' | 'live'> = {};
    const tape = kept ? run.tape = new ChatTape((bytes) => kept.pty.note(bytes), { ids: ids!, checkpoint: (bytes) => kept.pty.checkpoint?.(bytes) ?? false,
      shown: () => run.turnOpen || run.stopped || run.strict || run.restoreLevel !== undefined || run.open?.size || this.caps.has(sessionId) || this.leadsTableOrSeat(runId) ? null : { ...shown } }) : undefined;
    const write = (line: string) => { if (tape?.captured(line)) return; try { child.write(line); } catch { /* Exited. */ } };
    // While a journal is replayed, its events change only the run's own state (as chatRequest's would), and what the
    // window needs once the chat is taken up is kept: nothing reaches the window, tables, alerts or usage twice.
    let quiet: Replayed | null = journal ? { open: new Map() } : null;
    const emit = (event: import('../../../shared/chat').ChatEvent) => {
      // An answer to a nonblocking Codex question is a user message, even if its turn has already ended.
      if (event.type === 'user' && protocol.codex && !run.finished) {
        if (!quiet) { run.suggesting?.cancel(); run.suggesting = undefined; this.asked(run, event.text); this.capSend(run, event.text); }
        run.turnOpen = true; run.stopped = false;
      }
      if (event.type === 'model') { if (run.config) run.config = withModel(run.config, event); if (run.ready) run.ready = readyWith(run.ready, event); if (shown.ready) shown.ready = readyWith(shown.ready, event); }
      if (tape) { if (event.type === 'ready') shown.ready = event; else if (event.type === 'permissions') shown.permissions = event; else if (event.type === 'context-window') shown.contextWindow = event; else if (event.type === 'commands') shown.commands = event; }
      if (quiet) {
        if (event.type === 'done') { run.turnOpen = false; run.stopped = false; }
        else if (event.type === 'title') run.title = event.text;
        else if (event.type === 'permission') quiet.open.set(event.requestId, event); else if (event.type === 'permission-done') quiet.open.delete(event.requestId);
        return;
      }
      if (run.finished && event.type !== 'permission-done') return;
      if (event.type === 'done' && event.isError && event.error) event = { ...event, error: this.namedAccount(run, event.error) };
      // A suggested reply is shown in a chat of its own (not at a Round Table, not a side chat), with the setting on, and only until a new turn starts.
      if (event.type === 'suggestion' && (run.side || run.turnOpen || this.leadsTableOrSeat(runId) || !this.suggestionsOn(run))) return;
      // The reply's text, for the suggestion Trace asks for once it ends (the last message with text is the reply's end).
      if (event.type === 'assistant' && !run.side) { const said = event.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n\n'); if (said.trim()) run.lastReply = said; }
      // Not of the conversation: a name for its channel, and nothing else that follows the chat hears of it.
      if (event.type === 'title') { this.titled(run, event.text); return; }
      // The window size goes with the run's usage (and from there to every view), not into the conversation.
      if (event.type === 'context-window') { try { this.dependencies.onContextWindow?.(runId, event.size, event.used); } catch { this.dependencies.onEventError?.(); } return; }
      if (event.type === 'agent-usage') { try { this.dependencies.onAgentUsage?.(runId, event); } catch { this.dependencies.onEventError?.(); } return; }
      // A Hermes chat's session, once open, is watched in Hermes' gateway too (docs/hermes.md, Gateway viewer).
      if (event.type === 'ready' && run.agentId === HERMES_ID && !run.hermesWatch && inner instanceof AcpStream) { const acp = inner; try { run.hermesWatch = this.dependencies.watchHermes?.(event.conversationId, (type, payload) => { void this.inOrder(() => { if (!run.finished) acp.gatewayEvent(type, payload); }); }, run.session.accountProfileId); } catch { this.dependencies.onEventError?.(); } }
      // A Round Table's reviewer asking to edit is declined at once: a line in the thread instead of an approval card.
      // At Full access its commands are allowed at once ('' : nothing to show), with no card or alert either.
      // A side chat's edit (or leaving plan mode) is declined at once, with a line in its thread. A Codex side chat's every
      // request is: its read-only sandbox runs what Codex counts as safe without asking, and asks about the rest (a command
      // it does not know, file changes, an MCP tool), which, allowed, might run outside that sandbox.
      if (event.type === 'permission' && run.side && (isEdit(event) || run.session.engine !== 'claude')) { run.chat?.answer(event.requestId, false); emit({ type: 'notice', text: sideDeclined(run.session.engine, run.agentName, event.toolName, isEdit(event)) }); return; }
      // A channel's message to a bot: nobody is asked (docs/bots.md, section 26). Its own read-only commands go through, anything else is declined, with a line in the thread.
      // One whose message has not gone yet says nothing of the turn under way: the one before it does.
      let now = event.type === 'permission' ? this.caps.get(sessionId) : undefined; while (now && !now.sent && !now.table) now = now.prior;
      // Once the person wrote into that turn, what it may do goes through all the same, and the rest is asked of them, below.
      const held = now?.alone ?? now?.joined;
      if (event.type === 'permission' && held && now?.sent && !now.table) {
        // gh reads the repository of the folder it runs in, and another checkout may lie inside this one: so not from a folder in it.
        const { cwd, engine } = run.session; const inner = event.folders?.some((folder) => !withinFolder(cwd, folder)); const rules = inner ? held.filter((rule) => !rule.startsWith('Bash(gh ')) : held;
        const allow = !event.beyond && allowedAlone(rules, toolAsked(engine, event.tool ?? event.toolName), event.input, cwd, [], (files) => printable(files, cwd, event.folders));
        if (allow || now.alone) {
          run.chat?.answer(event.requestId, allow, false, undefined, allow ? undefined : DECLINED_ALONE, 'trace');
          if (!allow) emit({ type: 'notice', text: `Declined ${askMessage(event).replace(/^(Approve|Question:) /, '')}: nobody is asked while the bot works on a channel’s message. Write here to be asked.` }); return;
        }
      }
      // A Codex turn from Discord asks even to print a file (seen with codex-cli 0.172): Trace accepts a plain read itself, and the rest waits for the person (docs/bots.md, 19.1).
      // In a folder inside the chat's own only files are read: it may be a link out of it, or another checkout.
      if (event.type === 'permission' && run.session.engine === 'codex' && run.strict && now?.strict && now.sent && !now.table && fromDiscord(now.marker) && !event.beyond) {
        // The files that came with the message are not in it: Trace keeps them, and only those very ones are read, whatever they are.
        const { cwd } = run.session; const folders = event.folders ?? [cwd]; const printing = READ_RULES.filter((rule) => rule.endsWith(':*)')); const tool = toolAsked('codex', event.tool ?? event.toolName); const root = this.dependencies.attachmentRoot; const sent = now.files ?? [];
        if (allowedAlone(event.folders ? printing : READ_RULES, tool, event.input, cwd, [], (files) => folders.every((folder) => files.every((file) => sourceFile(cwd, path.resolve(folder, file)) !== undefined)))
          || root && sent.length && allowedAlone(printing, tool, event.input, root, [], (files) => files.every((file) => sent.includes(file) && keptFile(root, file)))) { run.chat?.answer(event.requestId, true, false, undefined, undefined, 'trace'); return; }
      }
      if (event.type === 'permission') { const handled = this.tables.observe({ sessionId, runId, event }) ?? this.chains.observe({ sessionId, runId, event }); if (handled !== null) { if (handled) emit({ type: 'notice', text: handled }); return; } }
      // Cut where it is made, as for a terminal's prompt: a whole shell command can be kilobytes.
      // Claude's question (AskUserQuestion) is said as one, not as a tool to approve.
      if (event.type === 'permission') this.notifyAttention(runId, askMessage(event), askKind(event));
      if (event.type === 'permission-done' && !run.finished) this.send(run.owner, { type: 'answered', sessionId, runId, at: new Date().toISOString() });
      // Kept for a window that loads again while the chat runs (replayChat): its conversation, and what still waits for an answer.
      if (event.type === 'ready') this.rememberReady(run, event);
      else if (event.type === 'permission') (run.open ??= new Map()).set(event.requestId, event);
      else if (event.type === 'permission-done') run.open?.delete(event.requestId);
      else if (event.type === 'done' && run.open?.size) { const still = new Set(event.open ?? []); for (const id of [...run.open.keys()]) if (!still.has(id)) run.open.delete(id); }
      // A Hermes turn's end is its prompt's answer (hermesTurn): a `done` also ends each message only waiting behind it.
      if (event.type === 'done') { run.turnOpen = false; run.turnFrom = undefined; run.stopped = false; if (!run.hermesSession) { run.turnEnded?.(); run.turnEnded = undefined; } this.turnCapEnded(run); }
      try { this.dependencies.onChat?.(run.owner, { sessionId, runId, event }); } catch { this.dependencies.onEventError?.(); }
      // After the window has it, so a reply that ends a round reaches the window before the next round starts.
      if (event.type !== 'permission') { try { this.tables.observe({ sessionId, runId, event }); } catch { this.dependencies.onEventError?.(); } try { this.chains.observe({ sessionId, runId, event }); } catch { this.dependencies.onEventError?.(); } }
      if (event.type === 'done' && !event.isError) { this.suggestFor(run); this.titleFor(run); }
    };
    // Claude's settings response may contain private configuration. Keep it out of runner journals.
    const showEffort = !kept && !run.side && !run.oneShot;
    // So a kept chat, which is never asked, still knows the effort it started on. Not when taken back: another may have been chosen since, and its checkpoint says which.
    const effort = !journal && run.config?.engine === 'claude' ? run.config.effort : undefined;
    const inner: ChatStream = protocol.codex ? new CodexStream(write, emit, { ...protocol.codex, ...(ids ? { ids } : {}) }) : protocol.gemini ? new GeminiStream(write, emit, { ...protocol.gemini, permissions, ...(ids ? { ids } : {}), ...(tape ? { timers: tape.timers } : {}) }) : protocol.acp ? new AcpStream(write, emit, { cwd: protocol.acp.cwd, model: protocol.acp.model, ...(protocol.acp.resumeId ? { resumeId: protocol.acp.resumeId } : {}), ...(protocol.acp.forkOf ? { forkOf: protocol.acp.forkOf } : {}), ...(run.agentId === HERMES_ID ? { onTurn: (id: string, running: boolean) => this.hermesTurn(run, id, running) } : {}), permissions }, protocol.acp.agent) : new ClaudeStream(write, emit, permissions, permissions, ids, tape?.timers, showEffort, effort);
    // What a channel's message was allowed (TurnCap.joined) is not the person's next turn's, though one reply spans both.
    inner.onward = () => { for (let cap = this.caps.get(sessionId); cap; cap = cap.prior) if (cap.joined) cap.joined = []; };
    const stream = tape ? tape.wrap(inner) : inner;
    run.chat = stream;
    const listen = () => {
      // A turn the program began by itself may end with no `done`: a kept chat's level is looked at after each thing it says.
      child.onData((data) => { void this.inOrder(() => { if (!run.finished) { stream.push(data); this.keptLevel(run); } }); });
      // Claude's own error messages explain a failed start, as a terminal's last lines do.
      child.onStderr((data) => { run.outputTail = (run.outputTail + data).slice(-OUTPUT_TAIL); });
    };
    if (!journal || !tape) { listen(); stream.start(); return null; }
    const failure = tape.replay(journal, stream, (action) => { if (action.do === 'checkpoint') shown = { ...action.state.shown }; else this.redo(run, action); });
    if (failure) return failure;
    // Live from here: what the program wrote after its journal was read waits in the runner's pty for this listener,
    // attached by adoptChat once the run is registered and the window has it (an approval or a done in it is not lost).
    const replayed: Replayed = { ...quiet!, ...shown }; quiet = null; replayed.live = listen; return replayed;
  }

  /**
   * A bot routine's message is about to be sent to this chat (docs/bots.md, section 7): until the turn of the message
   * holding `marker` ends, whatever is sent there runs at no more than `level`. Lapses unsent after `ms`.
   */
  capTurn(sessionId: string, level: PermissionLevel, marker: string, ms = TURN_CAP_MS, strict = false, alone?: readonly string[]) {
    // A cap still holding (an earlier routine's turn, or its table's hold) is kept under this one: the lower level of the
    // two, the table's hold and its run, and put back if this routine's message is not sent (uncapTurn).
    // One that only lasts on after its turn (ended) lowers nothing, and is put back the same way.
    const prior = this.caps.get(sessionId); const under = prior?.ended ? undefined : prior;
    this.caps.set(sessionId, { level: under && LEVEL_RANK[under.level] < LEVEL_RANK[level] ? under.level : level, marker, until: Date.now() + ms, sent: false, ...(prior?.table ? { table: prior.table, runId: prior.runId } : {}), ...(prior ? { prior } : {}), ...(strict || under?.strict ? { strict: true } : {}), ...(alone ? { alone } : {}) });
  }
  /**
   * The routine's message was not sent (the chat was held, or could not open): the cap before it comes back, or with none,
   * the chat goes back to the person's level (a table's hold this routine began ends). `late`: nobody knows that it was
   * not sent (the window did not answer in time), so it is still capped if it comes.
   */
  uncapTurn(sessionId: string, late = false) {
    const cap = this.caps.get(sessionId); if (late) this.rememberCap(sessionId, cap); if (cap?.prior) { this.caps.set(sessionId, cap.prior); return; }
    const table = cap?.table; if (table) { this.settleTable(table); return; }
    this.caps.delete(sessionId); const run = this.runs.get(sessionId); if (run && !run.turnOpen) { this.restoreLevel(run); this.unstrict(run); }
  }
  /**
   * A cap that ended before its message was seen to go, and those under it: the message may still come (a window that
   * answers late, one offered on its tile and sent long after), and must not run at the person's level then. Kept once
   * used, as two runs of a routine have the same marker.
   */
  private rememberCap(sessionId: string, cap: TurnCap | undefined) {
    for (let item = cap; item; item = item.prior) {
      if (item.sent || item.table) continue;
      const late = this.lateCaps.get(sessionId) ?? new Map<string, Pick<TurnCap, 'level' | 'strict' | 'alone'>>(); this.lateCaps.set(sessionId, late);
      late.delete(item.marker); late.set(item.marker, { level: item.level, ...(item.strict ? { strict: true } : {}), ...(item.alone ? { alone: item.alone } : {}) });
      if (late.size > LATE_CAPS) late.delete(late.keys().next().value!);
    }
  }
  /** Whether a message from Discord must wait for this chat: a Codex one at work, also in a turn it began by itself (capSend). Asked first where the window sends, which could only say that it was not sent. */
  strictBusy(sessionId: string) { const run = this.runs.get(sessionId); return run?.session.engine === 'codex' && !run.finished && (run.turnOpen === true || run.chat?.atWork?.() === true); }
  /** Before a message goes to a chat: at most the routine level while a routine's cap holds, or for a routine's message that comes after its cap ended (rememberCap); else the person's level. */
  private capSend(run: ManagedRun, text: string) {
    const id = run.session.sessionId; const cap = this.caps.get(id);
    // Codex takes its policy only as a turn starts: a message from Discord never joins one under way (one it began by itself too), which runs at the person's level. Before any cap is changed, so that turn goes on as it was.
    const strict = cap?.strict && text.includes(cap.marker) || [...this.lateCaps.get(id) ?? []].some(([marker, late]) => late.strict && text.includes(marker));
    if (strict && this.strictBusy(id)) throw new HubError('STRICT_BUSY', 'Codex is working in this chat, so the message from Discord was not sent. Send it again once it has finished.');
    if (!run.turnOpen) run.turnFrom = { at: new Date().toISOString(), head: text.trimStart().split('\n', 1)[0].slice(0, 200) };
    if (cap && !cap.sent && !cap.table && Date.now() > cap.until) { this.rememberCap(id, { ...cap, prior: undefined }); if (cap.prior) this.caps.set(id, cap.prior); else this.caps.delete(id); }
    if (!this.caps.has(id) || !text.includes(this.caps.get(id)!.marker)) { const late = [...this.lateCaps.get(id) ?? []].find(([marker]) => text.includes(marker)); if (late) this.capTurn(id, late[1].level, late[0], undefined, late[1].strict, late[1].alone); }
    // The first message after a turn nobody was asked in: that turn's hold ends, and the chat is at the person's level again before a cap of this message's own. In a turn Claude began itself, it ends with that turn.
    const working = run.turnOpen || run.chat?.atWork?.() === true; let above: TurnCap | undefined; let over = this.caps.get(id); while (over && !over.ended) { above = over; over = over.prior; }
    if (over && !above && (working || text.includes(over.marker))) over.ended = undefined; else if (over) { if (above) above.prior = undefined; else this.caps.delete(id); if (!working) { this.restoreLevel(run); this.unstrict(run); } }
    const live = this.caps.get(id); if (!live || !run.chat) { if (!run.turnOpen) { if (run.restoreLevel !== undefined) this.restoreLevel(run); this.unstrict(run); } else if (this.asksAlways(run)) this.holdAsk(run, true); return; }
    // A turn from Discord asks as Claude's default mode (Codex: read-only, asking for the rest), whatever the person's own; a chat that cannot is not sent to.
    if (live.strict) { if (!run.chat.strictAsk) throw new HubError('STRICT_ASK', 'This chat cannot be made to ask before every edit and command, so the message from Discord was not sent.'); run.chat.strictAsk(true); run.strict = true; }
    // A turn held at Ask really asks, in every chat that can (a table's Gemini seat only reads at Ask). Before the level is lowered, so the person's own mode is never sent.
    this.holdAsk(run, live.level === 'ask' || this.asksAlways(run));
    // The person's own words (not a waiting message's own) joined the channel's turn, whatever waits above it: they are there, so it asks them what it may not do by itself. In one the agent began by itself (`over`), everything.
    if (text.includes(live.marker)) { live.sent = true; live.runId = run.session.runId; if (live.strict) live.files = splitFiles(text).files; }
    else { let joins: TurnCap | undefined = live; while (joins && !joins.sent && !joins.table && !text.includes(joins.marker)) joins = joins.prior; if (joins?.sent && joins.alone) { joins.joined = joins === over ? [] : joins.alone; joins.alone = undefined; } }
    if (live.alone) { if (!run.agentHeld && run.restoreLevel !== undefined) run.tape?.record({ do: 'back', level: null }); run.agentHeld = true; } else if (run.restoreLevel === undefined) run.agentHeld = false;
    const current = run.chat.permissions(); if (LEVEL_RANK[current] <= LEVEL_RANK[live.level]) return;
    const own = run.restoreLevel ?? current; this.goesBackTo(run, own); run.chat.setPermissions(live.level);
    if (live.alone) { this.tell(run, `This turn is an agent's message: it runs at ${LEVEL_WORDS[live.level]} and asks nobody. The chat is back at ${LEVEL_WORDS[own]} with your next message.`); return; }
    this.tell(run, `This turn is a bot routine's: it runs at ${LEVEL_WORDS[live.level]}, the level the bot's routines may use. The chat goes back to ${LEVEL_WORDS[own]} when it ends.`);
  }
  /**
   * A routine's message to a chat that leads a Round Table goes on to every seat, and the table works on it over many
   * turns (discussion rounds and the carry-out, a hierarchy's steps one seat at a time). So the cap holds for the lead and
   * every seat, on each of their turns, until the table settles (settleTable). A seat's own lower cap is kept. True when
   * this send started the hold, so a send that fails lifts it (and only then: an earlier routine's hold stays).
   */
  private capSeats(lead: ManagedRun, leadRunId: string) {
    const cap = this.caps.get(lead.session.sessionId); if (!cap) return false;
    const began = ![...this.caps.values()].some((other) => other.table === leadRunId); cap.table = leadRunId; cap.runId = leadRunId;
    for (const runId of (this.chains.has(leadRunId) ? this.chains : this.tables).seats(leadRunId)) {
      const seat = this.chatRun(runId); if (!seat || seat === lead) continue;
      const own = this.caps.get(seat.session.sessionId); if (own && own.table !== leadRunId && LEVEL_RANK[own.level] <= LEVEL_RANK[cap.level]) continue;
      this.caps.set(seat.session.sessionId, { level: cap.level, marker: cap.marker, until: cap.until, sent: false, runId, table: leadRunId, ...(cap.strict ? { strict: true } : {}) });
    }
    return began;
  }
  /**
   * A table is at rest (tableHost emit: idle with nothing waiting, waiting for the person, or closed), or its routine's
   * message did not go: every cap it holds ends, and each chat not in a turn goes back to the person's level (one in a
   * turn does when that turn ends, turnCapEnded).
   */
  private settleTable(leadRunId: string) {
    for (const [sessionId, cap] of [...this.caps]) {
      if (cap.table !== leadRunId) continue;
      // A later routine's cap still waiting for its message stays, as its own cap: its message may go after the table rests.
      if (cap.prior && !cap.sent) { this.caps.set(sessionId, { level: cap.level, marker: cap.marker, until: cap.until, sent: false, ...(cap.strict ? { strict: true } : {}), ...(cap.alone ? { alone: cap.alone } : {}) }); continue; }
      this.rememberCap(sessionId, cap.prior); this.caps.delete(sessionId);
      const run = this.runs.get(sessionId); if (run && !run.turnOpen) { if (run.restoreLevel !== undefined) this.restoreLevel(run); this.unstrict(run); }
    }
  }
  /** A chat's turn ended: the routine's own turn ends its cap (not a table's: settleTable), and with no cap left the chat goes back to the person's level. */
  private turnCapEnded(run: ManagedRun) {
    // Its cap may stand under one whose message waits: over all the same, so it does not come back if that one is not sent.
    const id = run.session.sessionId; let above: TurnCap | undefined; let cap = this.caps.get(id); while (cap && !cap.sent && !cap.table) { above = cap; cap = cap.prior; }
    if (cap?.sent && !cap.table) { this.rememberCap(id, cap.prior); if (cap.alone) { cap.ended = true; cap.prior = undefined; return; } if (above) above.prior = undefined; else this.caps.delete(id); }
    if (!this.caps.has(id)) { if (run.restoreLevel !== undefined) this.restoreLevel(run); this.unstrict(run); }
  }
  /** A cap is over: Ask is the person's own mode again, except in a bot's own chat or task, where it always asks. */
  private unstrict(run: ManagedRun) { if (run.strict) { run.strict = false; if (run.chat && !run.finished) run.chat.strictAsk?.(false); } this.holdAsk(run, this.asksAlways(run)); }
  /** A bot's chat, or the channel its routine's task runs in: set to Ask, it asks (the owner's rule, 2026-12-27). */
  private asksAlways(run: ManagedRun) { return Boolean(this.dependencies.asks?.(run.session.sessionId)); }
  private holdAsk(run: ManagedRun, on: boolean) { if (!run.chat?.realAsk || run.finished || Boolean(run.asking) === on) return; run.asking = on; run.chat.realAsk(on); }
  /**
   * The chat goes back to the person's level. One kept in the background runner while it was lower (`keptLow`) never while
   * anything runs in it, as this Trace did not see whose turn that is; never above its bot's level now; and when that
   * cannot be told, it stays as low as it is until the person sets it.
   */
  private restoreLevel(run: ManagedRun) {
    let level = run.restoreLevel; if (level === undefined) return;
    if (run.keptLow) {
      if (run.turnOpen || run.chat?.atWork?.()) return; let most: PermissionLevel | null = null; try { most = this.dependencies.botLevel?.(run.session.sessionId) ?? null; } catch { /* It stays low. */ }
      run.keptLow = false; if (most === null) level = undefined; else if (LEVEL_RANK[most] < LEVEL_RANK[level]) level = most;
    }
    this.goesBackTo(run, undefined); if (level !== undefined && run.chat && !run.finished) run.chat.setPermissions(level);
  }
  /** The person's level while a cap holds the chat lower. Noted in a kept chat's journal too, as nothing else says it after a restart; not for an agent's message, which a crash can leave there and whose level holds until the person writes. */
  private goesBackTo(run: ManagedRun, level: PermissionLevel | undefined) { if (run.restoreLevel === level) return; run.restoreLevel = level; if (!run.agentHeld) run.tape?.record({ do: 'back', level: level ?? null }); }
  /** A chat taken up while it was held lower: back at the person's level once nothing runs in it, and no message of a routine's is about to go. */
  private keptLevel(run: ManagedRun) { if (run.keptLow && !this.caps.has(run.session.sessionId)) this.restoreLevel(run); }
  private tell(run: ManagedRun, text: string) { try { this.dependencies.onChat?.(run.owner, { sessionId: run.session.sessionId, runId: run.session.runId, event: { type: 'notice', text } }); } catch { this.dependencies.onEventError?.(); } }

  /** What a note says Trace did to a chat, done again as chatRequest did it (the run's turn and Stop with it). */
  private redo(run: ManagedRun, action: ChatAction) {
    const chat = run.chat!;
    if (action.do === 'start') chat.start();
    else if (action.do === 'send') { run.turnOpen = true; run.stopped = false; chat.send(action.text, action.images); }
    else if (action.do === 'compact') { run.turnOpen = true; if (chat.compact?.() === false) run.turnOpen = false; }
    else if (action.do === 'answer') chat.answer(action.requestId, action.allow, action.allowEdits, action.answers, action.reason, action.by);
    else if (action.do === 'interrupt') { run.stopped = true; chat.interrupt(action.by); }
    else if (action.do === 'permissions') chat.setPermissions(action.level);
    else if (action.do === 'back') { run.restoreLevel = action.level ?? undefined; run.keptLow = action.level !== null; }
    else if (action.do === 'read-only') chat.setReadOnly(action.value);
    else if (action.do === 'strict') { chat.strictAsk?.(action.value); run.strict = action.value; }
    else if (action.do === 'asks') { chat.realAsk?.(action.value); run.asking = action.value; }
    else if (action.do === 'title') chat.title?.(action.id, action.context);
    else if (action.do === 'model') chat.setModel?.({ ...(action.model ? { model: action.model } : {}), ...(action.effort !== undefined ? { effort: action.effort } : {}) });
  }

  /**
   * A chat the background runner kept while Trace was closed (docs/background-runner.md, section 10): its stream is built
   * again as it first was, its journal replayed into it, and it goes on live. The window gets the conversation from the
   * CLI's own transcript, whether a reply is under way, and the approvals still open. One that cannot be taken up (its
   * journal passed its cap, it sat at a Round Table, or the replay did not hold) is stopped instead: the start then goes
   * on as after a quit, and the returned line says why in its thread.
   */
  private async adoptChat(owner: number, held: HeldRun): Promise<RunningSession | string> {
    const { meta, pty, journal } = held; const config = meta.config; const kept = meta.chat;
    const session: RunningSession = { ...meta.session, pid: pty.pid };
    let resolveExit!: () => void; const exit = new Promise<void>((resolve) => { resolveExit = resolve; });
    const run: ManagedRun = { owner, session, pty, ...(meta.nativeKey ? { nativeKey: meta.nativeKey } : {}), outputTail: '', pendingData: '', exit, resolveExit, stopping: null, finished: false, unacked: 0, paused: false, held: true, ...(typeof meta.launchStamp === 'string' ? { stamp: meta.launchStamp } : {}), config };
    const usable = journal && !journal.overflowed && kept && SEED.test(kept.seed) && isChatRun(config) && (config.engine === 'claude' || (config.engine === 'codex' && kept.codex) || (config.engine === 'gemini' && kept.gemini));
    const replayed = usable ? this.attachChat(run, pty as ChatProcess, config.engine === 'codex' ? { codex: kept.codex! } : config.engine === 'gemini' ? { gemini: kept.gemini! } : {}, kept.level, { seed: kept.seed, pty: pty as unknown as NotedChat }, journal.entries) : null;
    if (!replayed || typeof replayed === 'string') {
      await this.discard(pty);
      const why = !journal ? 'what it did meanwhile could not be read' : journal.overflowed ? `its record passed the ${JOURNAL_BYTES / 1024 / 1024} MB Trace keeps for a chat` : replayed === 'table' ? 'it was at a Round Table' : 'Trace could not follow what it did meanwhile';
      return `This chat kept running while Trace was closed, but Trace could not take it up (${why}), so it stopped it and started the conversation again. A reply it was writing then was cut off.`;
    }
    this.runs.set(session.sessionId, run); if (replayed.ready) this.rememberReady(run, replayed.ready); if (replayed.open.size) run.open = new Map(replayed.open);
    // Its journal may end with a Discord turn's strict Ask on (strictAsk), but no cap outlives a restart: the person's mode comes back.
    if (!this.caps.has(session.sessionId)) this.unstrict(run);
    if (config.engine === 'codex' || config.engine === 'gemini') void this.keptShot(run, config.engine);
    pty.onExit(({ exitCode, signal }) => this.finish(run, exitCode, signal));
    try { this.dependencies.onAdopted?.(session, meta, owner); } catch { this.dependencies.onEventError?.(); }
    this.send(owner, { type: 'started', ...session });
    const said = (event: ChatEvent) => { try { this.dependencies.onChat?.(owner, { sessionId: session.sessionId, runId: session.runId, event }); } catch { this.dependencies.onEventError?.(); } };
    // The conversation as the CLI saved it (with what it did while Trace was closed), and a reply still under way.
    const conversation = replayed.ready?.type === 'ready' ? replayed.ready.conversationId : '';
    let history: Extract<ChatEvent, { type: 'history' }> | null = null;
    // Its output waits for replayed.live below, so the history goes first however long its thumbnails take.
    if (conversation && isBuiltInAgent(config)) try { history = await this.dependencies.chatHistory?.({ ...config, resumeId: conversation }) ?? null; } catch { /* Shown without its earlier messages. */ }
    if (history || run.turnOpen) said({ ...(history ?? { type: 'history', messages: [], results: {} }), ...(run.turnOpen ? { working: true as const } : {}) });
    if (replayed.ready) said(replayed.ready);
    if (replayed.permissions) said(replayed.permissions);
    if (replayed.commands) said(replayed.commands);
    if (replayed.contextWindow?.type === 'context-window') try { this.dependencies.onContextWindow?.(session.runId, replayed.contextWindow.size, replayed.contextWindow.used); } catch { this.dependencies.onEventError?.(); }
    for (const asked of replayed.open.values()) { said(asked); if (asked.type === 'permission') this.notifyAttention(session.runId, askMessage(asked), askKind(asked)); }
    replayed.live?.(); void this.inOrder(() => { if (!run.finished) this.keptLevel(run); });
    return session;
  }

  /**
   * What a taken-up Codex or Gemini chat's suggested replies are asked through (suggestFor): its CLI and environment, on its
   * own account, found again as start finds them (neither chat's own launch adds a variable they need), since the runner
   * keeps neither. Not waited for: a reply that ends before they are found gets no suggestion, and none at all when the CLI
   * cannot be found.
   */
  private async keptShot(run: ManagedRun, name: 'codex' | 'gemini') {
    try {
      const base = await this.environment(); const env = this.dependencies.profileEnvironment?.(base, run.session.accountProfileId, name) ?? base; const engine = await this.discover(name, env);
      if (engine.executable && !run.finished) run.oneShot = { engine: name, executable: engine.executable, env: { ...env, ...engine.executable.extraEnv } };
    } catch { /* No suggestions for it. */ }
  }

  /** Stops a kept run that is not taken up, its whole process tree, as Stop does. */
  private async discard(pty: IPty) {
    let ended!: () => void; const exit = new Promise<void>((resolve) => { ended = resolve; }); pty.onExit(() => ended());
    try { await stopProcess(pty, exit, this.dependencies.stopDependencies); }
    catch { throw new HubError('STOP_FAILED', 'This chat kept running while Trace was closed, and Trace could neither take it up nor stop it. End its program in your system’s process manager, then start the channel again.'); }
  }

  /** Whether this chat's suggested replies are on: Claude Code's own, or (Codex and Gemini) the ones Trace asks for. */
  private suggestionsOn(run: ManagedRun) { const on = this.dependencies.suggestions?.() ?? { claude: true, others: false }; if (on.engines?.[run.session.engine] === false) return false; return run.session.engine === 'claude' ? on.claude : run.oneShot ? on.others : false; }
  /**
   * Once a Codex or Gemini chat's reply with text ends, asks for a suggested next message (chat/suggest.ts), in a chat
   * of its own with the setting on. Its tokens are counted with the run even when no suggestion comes of it; it is not
   * shown once a new message was sent, the run ended or joined a table, or the setting was turned off.
   */
  private suggestFor(run: ManagedRun) {
    run.suggesting?.cancel(); run.suggesting = undefined;
    const shot = run.oneShot; const reply = run.lastReply?.trim(); const { sessionId, runId } = run.session;
    if (!shot || !reply || run.side || run.finished || this.leadsTableOrSeat(runId) || !this.suggestionsOn(run)) return;
    const id = randomUUID(); let handle: { cancel(): void } | undefined;
    handle = (this.dependencies.suggest ?? suggest)(shot.engine, shot.executable, shot.env, suggestionPrompt(run.lastAsk ?? '', reply), (result) => {
      if (handle && run.suggesting === handle) run.suggesting = undefined;
      if (result?.usage) try { this.dependencies.onSuggestionUsage?.(runId, id, result.usage, shot.engine, result.conversation ?? null); } catch { this.dependencies.onEventError?.(); }
      if (!result?.text || run.finished || run.turnOpen || this.leadsTableOrSeat(runId) || !this.suggestionsOn(run)) return;
      const by = result.usage ? { by: { model: result.usage.model, tokens: result.usage.input + result.usage.output } } : {};
      try { this.dependencies.onChat?.(run.owner, { sessionId, runId, event: { type: 'suggestion', text: result.text, ...by } }); } catch { this.dependencies.onEventError?.(); }
    });
    run.suggesting = handle;
  }

  /** A message of the person's went into a chat: what its suggestion and its title start from. */
  private asked(run: ManagedRun, text: string) { run.lastAsk = text; run.lastReply = ''; run.untitled = (run.untitled ?? TOPIC_EVERY - 1) + 1; run.asks = [...run.asks ?? [], text].slice(-TOPIC_ASKS); }
  /**
   * Once a reply ends, asks what the chat is about (chat/topic.ts): after the first, then every TOPIC_EVERY messages.
   * Only for a channel's own chat: a bot's is named by its bot, a Round Table by its task. Claude Code answers on the
   * chat's connection; Codex and Gemini take a one-shot run, counted as a suggestion's is, so only with that setting on.
   */
  private titleFor(run: ManagedRun) {
    const { sessionId, runId, engine } = run.session; const reply = run.lastReply?.trim(); const on = this.dependencies.suggestions?.();
    if (!this.dependencies.onTopic || !reply || !run.asks?.length || (run.untitled ?? 0) < TOPIC_EVERY || run.side || run.owner === HOST_OWNER || run.finished || this.leadsTableOrSeat(runId) || on?.engines?.[engine] === false) return;
    const shot = run.oneShot; const claude = engine === 'claude' && run.chat?.title; if (!claude && (!shot || !this.suggestionsOn(run))) return;
    run.untitled = 0; const context = topicContext(goodTopic(engine, run.title ?? this.dependencies.channelTitle?.(sessionId)), run.asks, reply);
    if (claude) { run.chat!.title!(TOPIC_ID + randomUUID(), context); return; }
    run.titling?.cancel(); const id = randomUUID(); let handle: { cancel(): void } | undefined;
    handle = (this.dependencies.suggest ?? suggest)(shot!.engine, shot!.executable, shot!.env, topicPrompt(context), (result) => {
      if (handle && run.titling === handle) run.titling = undefined;
      if (result?.usage) try { this.dependencies.onSuggestionUsage?.(runId, id, result.usage, shot!.engine, result.conversation ?? null); } catch { this.dependencies.onEventError?.(); }
      const title = cleanTopic(result?.text); if (title) this.titled(run, title);
    });
    run.titling = handle;
  }
  private titled(run: ManagedRun, title: string) {
    if (run.finished || run.side || this.leadsTableOrSeat(run.session.runId)) return; run.title = title;
    try { this.dependencies.onTopic?.(run.owner, { sessionId: run.session.sessionId, runId: run.session.runId, event: { type: 'title', text: title } }); } catch { this.dependencies.onEventError?.(); }
  }

  /** The window's messages, approvals and interruptions for a chat run. */
  chat(owner: number, payload: unknown) { return this.chatRequest(payload, false, (reference) => this.ownedRun(owner, reference)); }
  /**
   * The same from a paired phone or linked computer: the run is reached by its reference rather than through a window,
   * and what it causes goes to the owning window as if sent there. Whether the device may open a Round Table is the
   * remote server's check.
   */
  /** A running chat's launch stamp (null: none), or undefined when no chat runs on that session (docs/bots.md, section 19). */
  stampOf(sessionId: string): string | null | undefined { const run = this.runs.get(sessionId); return run && !run.finished && !run.stopping ? run.stamp ?? null : undefined; }
  /** Whether the chat on that session leads or sits at a Round Table: a turn from Discord is not sent to a table. */
  seatedAtTable(sessionId: string): boolean { const run = this.runs.get(sessionId); return Boolean(run && this.leadsTableOrSeat(run.session.runId)); }
  /** Stops the reply under way in a chat, as its Stop does, when one is (Discord's stop, docs/bots.md section 19): whether there was one. */
  interruptTurn(sessionId: string, by: StopBy = 'discord'): boolean { const run = this.runs.get(sessionId); if (!run?.chat || run.finished || !run.turnOpen) return false; run.stopped = true; run.chat.interrupt(by); return true; }
  /** A running chat's run, whether a turn is under way (`turn`: since when, and its message's first line, when Trace saw it start), and whether it waits on the person (an approval or a question); null when no chat runs there. */
  chatState(sessionId: string): { runId: string; turnOpen: boolean; awaiting: boolean; turn?: { at: string; head: string }; restarted?: true } | null {
    const run = this.runs.get(sessionId); if (!run?.chat || run.finished || run.stopping) return null;
    return { runId: run.session.runId, turnOpen: run.turnOpen === true, awaiting: run.chat.awaiting?.() === true || Boolean(run.open?.size), ...(run.turnOpen && run.turnFrom ? { turn: run.turnFrom } : {}), ...(run.session.restarted ? { restarted: true as const } : {}) };
  }
  /**
   * A window that loaded again while a bot's chat ran on (HOST_OWNER: a reload does not stop it) has nothing of its
   * conversation: it is given it as a chat taken up from the runner is (adoptChat), from the CLI's own transcript, with a
   * reply under way, the model and each approval still open. Whether there was such a chat.
   */
  async replayChat(sessionId: string): Promise<boolean> {
    const run = this.runs.get(sessionId); if (!run?.chat || run.finished || !run.config) return false;
    const { runId } = run.session; const config = run.config;
    // To the window alone (onReplay): nothing here is new, so it is not saved to the log again, passed to phones, or taken
    // by Discord for an approval to post a second time.
    const said = (event: ChatEvent) => { try { (this.dependencies.onReplay ?? this.dependencies.onChat)?.(run.owner, { sessionId, runId, event }); } catch { this.dependencies.onEventError?.(); } };
    const conversation = run.ready?.type === 'ready' ? run.ready.conversationId : '';
    let history: Extract<ChatEvent, { type: 'history' }> | null = null;
    if (conversation && isBuiltInAgent(config)) try { history = await this.dependencies.chatHistory?.({ ...config, resumeId: conversation }) ?? null; } catch { /* Shown without its earlier messages. */ }
    if (run.finished) return false;
    await this.inOrder(() => {
      said({ ...(history ?? { type: 'history', messages: [], results: {} }), ...(run.turnOpen ? { working: true as const } : {}) });
      if (run.ready) said(run.ready);
      for (const asked of run.open?.values() ?? []) said(asked);
    });
    return true;
  }
  /**
   * Stops the Round Table a chat leads, of either kind, as its Stop does (every seat's turn; the table stays open): a
   * paused bot does not go on working through the table its chat leads (docs/bots.md, section 21). Whether it led one.
   */
  stopTableOf(sessionId: string): boolean {
    const run = this.runs.get(sessionId); if (!run || run.finished) return false; const runId = run.session.runId;
    try { if (this.chains.has(runId)) { this.chains.stop(runId); return true; } if (this.tables.leads(runId)) { this.tables.stop(runId); return true; } } catch { this.dependencies.onEventError?.(); }
    return false;
  }
  /** Whether a run leads an open Round Table of either kind, so a message to it goes to the table (`table-send`). */
  leadsTable(runId: string) { return this.tables.leads(runId) || this.chains.has(runId); }
  /** A live bot's own request, never a replayed card, side chat, strict turn or table seat. */
  pendingBotFile(sessionId: string, runId: string, requestId: string, cwd: string, engine: string) {
    const run = this.runs.get(sessionId);
    if (!run?.chat || run.session.runId !== runId || run.session.engine !== engine || run.session.cwd !== cwd ||
        run.stopping || run.stopped || run.finished || !run.turnOpen || run.side || run.strict || this.leadsTableOrSeat(runId) ||
        run.chat.permissions() !== 'edits') return undefined;
    return run.chat.pendingFile?.(requestId);
  }
  chatRemote(payload: unknown) {
    return this.chatRequest(payload, true, (reference) => {
      const run = this.runs.get(reference.sessionId);
      if (!run || run.session.runId !== reference.runId) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.');
      return run;
    });
  }
  /** Kept chats that sat at a Round Table are noted so: a Trace that opens again does not take them up (the table's state is not kept). */
  private atTable(runIds: string[]) { for (const runId of runIds) this.chatRun(runId)?.tape?.record({ do: 'table' }); }
  private seated(runIds: string[]) { try { this.dependencies.onSeated?.(runIds); } catch { this.dependencies.onEventError?.(); } }
  /** A run sits at one table at a time: refused if any of these already sits at a table of the other kind (each kind checks its own). */
  private notSeated(runIds: string[], other: { isSeated(runId: string): boolean }) { if (runIds.some((runId) => other.isSeated(runId))) throw new HubError('TABLE_TAKEN', 'One of these chats is already at a Round Table.'); }
  /**
   * The person's message as the agent got it, with a small copy of each image (thumbnails.ts) for the threads that did not
   * send it: without them when none could be made, so those threads say how many there were. The images themselves are
   * not kept. `remote`: from a phone or linked computer, so the window adds the message (it did not send it).
   */
  private said(owner: number, reference: { sessionId: string; runId: string }, text: string, images: ChatImage[], remote: boolean) {
    const tell = (thumbnails: string[]) => { try { this.dependencies.onChat?.(owner, { sessionId: reference.sessionId, runId: reference.runId, event: { type: 'user', text, images: images.length, ...(thumbnails.length ? { thumbnails } : {}), ...(remote ? { remote: true as const } : {}) } }); } catch { this.dependencies.onEventError?.(); } };
    const draw = this.dependencies.thumbnails; if (!images.length || !draw) { void this.inOrder(() => tell([])); return; }
    void this.inOrder(async () => { let thumbnails: string[] = []; try { thumbnails = await draw(images); } catch { thumbnails = []; } tell(thumbnails); }, true);
  }
  /**
   * `/clear` (and `/new`, Claude Code's `/reset`) is Trace's, done from the chat's own box on the computer
   * (src/runtime/new-conversation.ts): sent to the agent as a message it would start a conversation the thread, its resume
   * and its usage do not follow. So it is refused wherever else it comes from (a phone, a linked computer, another agent's
   * channel tools, a Round Table), with what to do. Hermes' and Gemini's own `/reset` and `/new` go as written outside a table.
   */
  private clearRefused(engine: string, text: string, table: boolean) {
    const word = /^\s*(\/(?:clear|new|reset))(?=\s|$)/i.exec(text)?.[1]; if (!word) return;
    if (table) throw new HubError('CLEAR_HERE', `${word} is not sent at a Round Table: each seat keeps its own conversation. Close the table, then send ${word} in a chat on this computer.`);
    if (engine === 'claude' || engine === 'codex' && !/^\/reset$/i.test(word)) throw new HubError('CLEAR_HERE', `${word} starts a new conversation only from this chat on the computer it runs on, sent on its own (no words or pictures). It was not sent.`);
  }
  /** `remote`: from a phone or linked computer, so the person's message is marked for the window to add (it did not send it). */
  private chatRequest(payload: unknown, remote: boolean, find: (reference: { sessionId: string; runId: string }) => ManagedRun): Promise<{ path: string }> | void {
    const parsed = chatRequestSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_CHAT', 'Invalid chat request.');
    const run = find(parsed.data); const owner = run.owner;
    if (!run.chat || run.finished) throw new HubError('NOT_CHAT', 'This channel is not a running chat.');
    if (run.stopping) throw new HubError('SESSION_STOPPING', 'This channel is stopping.');
    const request = parsed.data;
    if (request.action === 'attach') { const keep = this.dependencies.saveAttachment; if (!keep) throw new HubError('ATTACH_UNAVAILABLE', 'This computer cannot take files for a chat right now.'); return keep(request.name, request.data).then((path) => ({ path }), () => { throw new HubError('ATTACH_FAILED', 'The file could not be saved on the computer. Check its free space.'); }); }
    // Whatever would make this chat work: a message, a compact, and at a Round Table it leads a message to the table, an approved plan, a next step, another review, or a waiting message sent on.
    if (request.action === 'send' || request.action === 'table-send' || request.action === 'compact' || request.action === 'table-continue' || request.action === 'table-review-again' || request.action === 'table-plan' && request.approve || request.action === 'table-waiting' && request.send) this.dependencies.refuseSend?.(request.sessionId);
    if (request.action === 'send') {
      if (!request.text.trim() && !request.images.length) throw new HubError('EMPTY_MESSAGE', 'Write a message or attach an image.');
      this.clearRefused(run.session.engine, request.text, false);
      // Gemini and other custom agents answer one message at a time (ChatParts joinsReply): one sent during a reply (from Tasks,
      // a review comment) is refused, so the run's turn and its reply stay one. Hermes takes it into the reply (AcpStream.joining).
      if (run.turnOpen && run.session.engine !== 'claude' && run.session.engine !== 'codex' && run.agentId !== HERMES_ID) throw new HubError('CHAT_BUSY', `${run.agentName ?? 'Gemini'} answers one message at a time. Send this once its reply has finished.`);
      // Before the send: a stream that fails at once emits `done` during send(), which must leave the run not busy.
      // A suggestion still being asked for is no longer wanted; this message and its reply are what the next one starts from.
      run.suggesting?.cancel(); run.suggesting = undefined; this.asked(run, request.text);
      this.capSend(run, request.text);
      run.turnOpen = true; run.stopped = false; run.chat.send(this.dependencies.undoNotes?.with(request.sessionId, request.text) ?? request.text, request.images); this.dependencies.undoNotes?.told(request.sessionId);
      this.said(owner, request, request.text, request.images, remote);
      // Remembered for a Round Table opened later: its newcomers get the latest messages, the person's too (a table's own
      // messages are remembered by the table, so not from `said`).
      try { this.tables.observe({ sessionId: request.sessionId, runId: request.runId, event: { type: 'user', text: request.text, images: request.images.length } }); } catch { this.dependencies.onEventError?.(); }
    }
    else if (request.action === 'compact') {
      if (!run.chat.compact) throw new HubError('COMPACT_UNAVAILABLE', 'This agent cannot compact its conversation from Trace.');
      if (run.turnOpen) throw new HubError('CHAT_BUSY', 'The agent is still answering. Compact once its turn has ended.');
      run.suggesting?.cancel(); run.suggesting = undefined; run.lastReply = '';
      run.turnOpen = true; if (run.chat.compact() === false) { run.turnOpen = false; throw new HubError('COMPACT_UNAVAILABLE', 'This agent cannot compact its conversation yet.'); }
      try { this.dependencies.onChat?.(owner, { sessionId: request.sessionId, runId: request.runId, event: { type: 'user', text: '/compact', images: 0 } }); } catch { /* The thread shows it from the window's own send. */ }
    }
    else if (request.action === 'answer') {
      if (request.allow && request.requestId.startsWith('codex-async-')) this.dependencies.refuseSend?.(request.sessionId);
      const reason = request.allow ? undefined : request.reason;
      if (!run.chat.answer(request.requestId, request.allow, request.allowEdits, request.answers, reason)) throw new HubError('ANSWERED', 'That request was already answered.');
      if (!request.allow) try { this.dependencies.onDenied?.(request.sessionId); } catch { this.dependencies.onEventError?.(); }
      // What was written instead of answering is part of the conversation, as a message is (the phone shows it from this).
      if (reason) this.said(owner, request, reason, [], remote);
    }
    else if (request.action === 'interrupt') { run.stopped = true; run.chat.interrupt('you'); }
    else if (request.action === 'permissions') {
      // Only on the computer itself: a phone or linked computer must not be able to give an agent full access.
      if (remote) throw new HubError('PERMISSIONS_LOCAL', 'Change an agent’s permissions on the computer it runs on.');
      // Auto is Claude's alone: another agent (a Round Table sets every seat) asks instead (levelFor).
      const level = levelFor(run.session.engine, request.level);
      // During a routine's turn the person's choice is what the chat goes back to; only a lower one applies at once.
      if (run.restoreLevel !== undefined) { this.goesBackTo(run, level); if (LEVEL_RANK[level] < LEVEL_RANK[run.chat.permissions()]) run.chat.setPermissions(level); }
      // So too while a channel's message holds a chat that was no higher: a higher level waits for the person's next message. Its cap may stand under one whose message waits.
      else { let cap = this.caps.get(request.sessionId); while (cap && !cap.sent && !cap.table) cap = cap.prior; if (cap?.sent && cap.alone && LEVEL_RANK[level] > LEVEL_RANK[cap.level]) this.goesBackTo(run, level); else run.chat.setPermissions(level); }
    }
    else if (request.action === 'model') {
      // As permissions: a phone or linked computer changes it through the channel's settings, for which it needs that permission.
      if (remote) throw new HubError('MODEL_LOCAL', 'Change this chat’s model in its channel settings.');
      if (!run.chat.setModel || run.session.engine === 'custom') throw new HubError('MODEL_RUNNING', `${run.agentName ?? 'This agent'} changes its model only while the channel is stopped.`);
      if (this.leadsTableOrSeat(request.runId)) throw new HubError('MODEL_TABLE', 'At a Round Table, change each agent’s model with Seats on the table’s bar.');
      if (run.session.engine === 'claude' && request.effort && !isClaudeEffort(request.effort)) throw new HubError('MODEL_EFFORT', 'Choose a Claude Code effort level.');
      run.chat.setModel({ ...(request.model ? { model: request.model } : {}), ...(request.effort !== undefined ? { effort: request.effort } : {}) });
    }
    else if (request.action === 'table-open') {
      // Every seat's run belongs to the window that shows the table; the lead's own entry (if listed) is this chat.
      for (const seat of request.seats ?? [request.partner, ...(request.planner ? [request.planner] : [])]) if (find(seat).owner !== owner) throw new HubError('STALE_SESSION', 'Those chats are not in the same window.');
      const saved = { ...(request.findings ? { findings: request.findings } : {}), ...(request.waiting !== undefined ? { waiting: request.waiting } : {}), ...(request.waitingImages?.length ? { waitingImages: request.waitingImages } : {}), ...(request.missed?.length ? { missed: request.missed } : {}) };
      let table: RoundTableState;
      if (request.kind === 'hierarchy') {
        // Without `seats` (before 1.26): the builder (this chat), the reviewer (partner) and the planner.
        if (!request.seats && !request.planner) throw new HubError('TABLE_PLANNER', 'A hierarchy Round Table needs its planner chat.');
        const seats = request.seats ?? legacySeats(request.partner.runId, request.planner!.runId);
        this.notSeated([request.runId, ...seats.map((seat) => seat.runId)], this.tables);
        table = this.chains.open(owner, request.runId, seats, { ...saved, ...(request.chain ? { chain: request.chain } : {}), rounds: request.rounds });
      } else {
        const seats = request.seats ?? [request.partner];
        this.notSeated([request.runId, ...seats.map((seat) => seat.runId)], this.chains);
        table = this.tables.open(owner, request.runId, seats, request.driverSeat ?? request.driver, request.rounds, { ...(request.rejoin ? { rejoin: true } : {}), ...(request.work ? { everyone: true } : {}), ...saved });
      }
      this.atTable([request.runId, ...(table.seats ?? []).map((seat) => seat.runId)]);
      this.seated(hiddenRuns(table));
    }
    else if (request.action === 'table-seats') {
      for (const seat of request.seats) if (find(seat).owner !== owner) throw new HubError('STALE_SESSION', 'Those chats are not in the same window.');
      const hierarchy = this.chains.has(request.runId);
      this.notSeated(request.seats.map((seat) => seat.runId).filter((runId) => runId !== request.runId), hierarchy ? this.tables : this.chains);
      const table = hierarchy ? this.chains.setSeats(request.runId, request.seats) : this.tables.setSeats(request.runId, request.seats, request.driverSeat, request.work === 'everyone');
      this.atTable((table.seats ?? []).map((seat) => seat.runId)); this.seated(hiddenRuns(table));
    }
    else if (request.action === 'table-send') {
      if (!request.text.trim() && !request.images.length) throw new HubError('EMPTY_MESSAGE', 'Write a message or attach an image.');
      this.clearRefused(run.session.engine, request.text, true);
      this.capSend(run, request.text); const began = this.capSeats(run, request.runId);
      // Refused (a message already waiting, too long): the routine's message did not go, so its hold ends here too.
      try { if (this.chains.has(request.runId)) this.chains.send(request.runId, request.text, request.images); else this.tables.send(request.runId, request.text, request.images); }
      catch (error) { if (began) this.settleTable(request.runId); throw error; }
      this.said(owner, request, request.text, request.images, remote);
    }
    else if (request.action === 'table-handoff' || request.action === 'table-compact') {
      // A seat's automatic handoff: only at a discussion table (a hierarchy's steps keep every seat's turns their own).
      if (!this.tables.leads(request.runId)) throw new HubError('TABLE_HANDOFF', 'Trace saves a seat\'s handoff by itself only at a discussion Round Table.');
      const seat = find(request.seat); if (seat.owner !== owner) throw new HubError('STALE_SESSION', 'Those chats are not in the same window.');
      this.tables.aside(request.runId, request.seat.runId, request.action === 'table-handoff' ? handoffRequest(request.percent, seat.session.engine === 'gemini' ? GEMINI_MEMORY_SERVER : undefined, true, seat.agentId === HERMES_ID ? handoffTag(seat.session.runId) : undefined) : null);
    }
    else if (request.action === 'table-plan') this.chains.plan(request.runId, request.approve, request.note);
    else if (request.action === 'table-continue') this.chains.continue(request.runId, request.skipChallenge === true);
    else if (request.action === 'table-review-again') this.chains.reviewAgain(request.runId);
    else if (request.action === 'table-next-drop') { if (!this.chains.has(request.runId)) throw new HubError('TABLE_STEP', 'Only a hierarchy Round Table keeps tasks from Tasks waiting.'); this.chains.dropNext(request.runId, request.index, request.head); }
    else if (this.chains.has(request.runId)) {
      // Only the builder edits at a hierarchy; the rest works as at any table.
      if (request.action === 'table-waiting') this.chains.waiting(request.runId, request.send);
      else if (request.action === 'table-rounds') this.chains.setRounds(request.runId, request.rounds);
      else if (request.action === 'table-stop') this.chains.stop(request.runId);
      else if (request.action === 'table-close') this.chains.close(request.runId);
      else throw new HubError('TABLE_FIXED', 'At a hierarchy Round Table only the builder edits files, and the builder is the channel that shows the table. To have another agent edit, open the table from that agent’s channel.');
    }
    else if (request.action === 'table-waiting') this.tables.waiting(request.runId, request.send);
    else if (request.action === 'table-driver') this.tables.setDriver(request.runId, request.seat ?? request.driver);
    else if (request.action === 'table-rounds') this.tables.setRounds(request.runId, request.rounds);
    else if (request.action === 'table-stop') this.tables.stop(request.runId);
    else this.tables.close(request.runId);
  }

  /** Round Tables, coordinated here so they run whichever window, phone or computer is watching. */
  private readonly tables = new RoundTables(this.tableHost());
  /** Hierarchy Round Tables (plan, build, review, fix, final review), on the same chat runs. */
  private readonly chains = new ReviewChains(this.tableHost());
  private tableHost(): TableHost { return {
    run: (runId) => { const run = this.chatRun(runId); return run ? { sessionId: run.session.sessionId, engine: run.session.engine as SeatEngine, ...(run.agentName ? { agentName: run.agentName } : {}), ...(run.agentId ? { agentId: run.agentId } : {}), cwd: run.session.cwd, owner: run.owner, permissions: run.chat!.permissions(), busy: run.turnOpen === true } : null; },
    send: (runId, text, images) => { const run = this.chatRun(runId); if (!run?.chat) return; this.capSend(run, text); run.turnOpen = true; run.chat.send(text, images); },
    setReadOnly: (runId, readOnly) => this.chatRun(runId)?.chat?.setReadOnly(readOnly),
    answer: (runId, requestId, allow) => { this.chatRun(runId)?.chat?.answer(requestId, allow); },
    interrupt: (runId, by) => this.chatRun(runId)?.chat?.interrupt(by),
    compact: (runId) => { const run = this.chatRun(runId); if (!run?.chat?.compact || run.turnOpen) return false; run.turnOpen = true; if (run.chat.compact() !== false) return true; run.turnOpen = false; return false; },
    emit: (owner, envelope) => { if (envelope.event.type === 'table' && atRest(envelope.event.table)) this.settleTable(envelope.runId); try { this.dependencies.onChat?.(owner, envelope); } catch { this.dependencies.onEventError?.(); } },
    stateOf: (cwd) => repositoryState(cwd),
    copies: { projectOf: (cwd) => this.dependencies.tableCopies?.projectOf(cwd) ?? null, refresh: async (cwd) => await this.dependencies.tableCopies?.refresh(cwd) ?? null, collect: async (cwd) => await this.dependencies.tableCopies?.collect(cwd) ?? null },
  }; }
  private chatRun(runId: string) { const run = [...this.runs.values()].find((candidate) => candidate.session.runId === runId); return run && run.chat && !run.finished ? run : null; }

  private flush(run: ManagedRun) {
    if (run.flushTimer) clearTimeout(run.flushTimer);
    run.flushTimer = undefined;
    const data = run.pendingData;
    run.pendingData = '';
    // Keep IPC payloads bounded. Xterm keeps parser state across chunk boundaries.
    for (let offset = 0; offset < data.length; offset += 16 * 1024) {
      this.send(run.owner, { type: 'data', sessionId: run.session.sessionId, runId: run.session.runId, data: data.slice(offset, offset + 16 * 1024) });
    }
    run.unacked += data.length;
    if (!run.paused && !run.finished && run.unacked > HIGH_WATER) {
      run.paused = true; try { run.pty.pause(); } catch { /* Exited. */ }
      run.stall = setTimeout(() => { run.unacked = 0; this.resume(run); this.dependencies.onStall?.(); }, this.dependencies.stallMilliseconds ?? STALL_MS);
    }
  }
  private resume(run: ManagedRun) {
    if (run.stall) clearTimeout(run.stall); run.stall = undefined;
    if (!run.paused) return; run.paused = false;
    if (!run.finished) try { run.pty.resume(); } catch { /* Exited. */ }
  }

  /** The window drew this much of a run's output; a paused CLI resumes once little enough is waiting. */
  ack(owner: number, payload: unknown) {
    const parsed = ackSessionSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_ACK', 'Invalid output acknowledgement.');
    const run = this.runs.get(parsed.data.sessionId);
    // Acknowledgements for a run that ended or was replaced are expected and ignored.
    if (!run || run.owner !== owner || run.session.runId !== parsed.data.runId) return;
    run.unacked = Math.max(0, run.unacked - parsed.data.bytes);
    if (run.paused && run.unacked < LOW_WATER) this.resume(run);
  }

  private ownedRun(owner: number, reference: { sessionId: string; runId: string }): ManagedRun {
    const run = this.runs.get(reference.sessionId);
    // A bot's chat the host runs (HOST_OWNER) is any window's to write to, stop and answer: the Bots page draws it (only the main window reaches here: handle()).
    if (!run || (run.owner !== owner && run.owner !== HOST_OWNER) || run.session.runId !== reference.runId) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.');
    return run;
  }

  /** The window's own running terminal (not a chat), before Trace types a request into it for the window (main.ts submitSession). */
  ownTerminal(owner: number, reference: RunReference) {
    const run = this.ownedRun(owner, reference);
    if (run.stopping) throw new HubError('SESSION_STOPPING', 'This channel is stopping.');
    if (run.chat) throw new HubError('CHAT_INPUT', 'This is a chat channel: send messages and interruptions through the chat.');
  }

  write(owner: number, payload: unknown) {
    const parsed = writeSessionSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_INPUT', 'Invalid terminal input.');
    const run = this.ownedRun(owner, parsed.data);
    if (run.stopping) throw new HubError('SESSION_STOPPING', 'This channel is stopping.');
    // A chat run's stdin is its JSON protocol: raw keystrokes (a Ctrl+C byte) would corrupt the next message.
    if (run.chat) throw new HubError('CHAT_INPUT', 'This is a chat channel: send messages and interruptions through the chat.');
    if (suspendsAgent(run.session.engine, parsed.data.data)) return;
    try { run.pty.write(parsed.data.data); }
    catch { throw new HubError('WRITE_FAILED', 'Terminal input could not be delivered.'); }
    run.custom?.input(parsed.data.data); this.reportTurn(run);
  }

  resize(owner: number, payload: unknown) {
    const parsed = resizeSessionSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_RESIZE', 'Invalid terminal dimensions.');
    const run = this.ownedRun(owner, parsed.data);
    if (!run.stopping) {
      // Output drawn at the old size goes out first, so every terminal following this run sees it before the resize.
      this.flush(run);
      this.resizePty(run, parsed.data.cols, parsed.data.rows);
    }
  }

  async stop(owner: number, payload: unknown) {
    const parsed = runReferenceSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_REFERENCE', 'Invalid channel reference.');
    // Repeated stops after exit are safe; an existing newer run still rejects the old reference.
    if (!this.runs.has(parsed.data.sessionId)) return;
    const run = this.ownedRun(owner, parsed.data);
    if (!run.stopping) run.stopping = this.terminate(run);
    await run.stopping;
  }

  /**
   * A Gemini CLI status: waiting for the person is a notice; working again after it, the notice is answered; idle, done
   * or failed after work, the turn ended. agy says idle when it opens too, which ends nothing.
   */
  private geminiStatus(run: ManagedRun, status: GeminiStatus) { this.agentStatus(run, run.gemini!, status); }
  /** An OSC 7501 status, from Gemini or (1.43.0) any other agent that sends it, against what that run last said. */
  private agentStatus(run: ManagedRun, said: { last: GeminiStatus['state'] | null; asked?: string }, status: GeminiStatus) {
    const last = said.last; const asked = said.asked; said.last = status.state; said.asked = status.state === 'blocked' ? status.message : undefined;
    // agy may say blocked again while it still waits on the same question: that is one notice, not another.
    if (status.state === 'blocked') { if (last !== 'blocked' || asked !== status.message) this.notifyAttention(run.session.runId, status.message, status.kind); }
    else if (status.state === 'working') { if (last === 'blocked') this.notifyResolved(run.session.runId); }
    else if (last === 'working' || last === 'blocked') this.notifyResolved(run.session.runId, true);
  }

  /**
   * The screen showed the agent stop working (screen-reader.ts): the turn has ended if the run stays quiet, the screen
   * does not show it working again, and the CLI's own signal (a hook, a notification) did not say so already. Only then
   * does Trace end the turn itself, so a missed hook still ends it, and a pause between steps does not (1.43.0). A run
   * that wrote in the meantime is looked at again once it has been quiet as long: up to 1.101.0 it was looked at once, so
   * a screen still being drawn half a second after its form closed left the turn open for good. Work or a question
   * meanwhile ends the wait (unsettle).
   */
  private settledTurn(run: ManagedRun, wait = SETTLED_MS) {
    this.unsettle(run);
    run.settle = setTimeout(() => {
      run.settle = undefined; if (run.finished || !run.screen || (run.turnEndAt ?? 0) >= (run.workingAt ?? 0)) return;
      const quiet = Date.now() - run.screen.wroteAt; if (quiet < SETTLED_MS - 500) { this.settledTurn(run, SETTLED_MS - quiet); return; }
      this.notifyResolved(run.session.runId, true);
    }, wait); run.settle.unref?.();
  }
  private unsettle(run: ManagedRun) { if (run.settle) clearTimeout(run.settle); run.settle = undefined; }

  /** A custom run's status reader: waiting is a notice, its going away answers it, and a turn's end is `finished`. */
  private customReader(run: ManagedRun, status: AgentDefinition['status'] | null, cols: number, rows: number) {
    return new CustomStatusReader(status ?? undefined, cols, rows, (change: CustomStatusChange) => {
      if (change.kind === 'waiting') this.notifyAttention(run.session.runId, change.message, 'screen');
      else this.notifyResolved(run.session.runId, change.kind === 'turn-ended');
    });
  }

  private geminiKnown(profileId?: string) { try { return new Set((this.dependencies.geminiKnown?.(profileId) ?? geminiConversations(undefined, 500).map((conversation) => conversation.id)).map((id) => id.toLowerCase())); } catch { return new Set<string>(); } }

  private finish(run: ManagedRun, exitCode: number, signal?: number) {
    if (run.finished) return;
    void run.sandbox?.dispose();
    run.screen?.dispose(); run.custom?.dispose(); if (run.settle) clearTimeout(run.settle);
    // Gemini CLI prints the conversation to resume as it quits; stopped by Trace it prints none, so agy's list says.
    if (run.gemini && !run.chat) {
      const printed = [...run.outputTail.matchAll(/agy --conversation=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)].at(-1)?.[1];
      let conversationId = printed ?? null; if (!conversationId) try { conversationId = this.dependencies.geminiConversation?.(run.session.cwd, run.gemini.since, run.gemini.known, run.session.accountProfileId) ?? null; } catch { /* Not resumable. */ }
      // One agy already had when this run started (the person's own, or another channel's) is not what this run wrote.
      if (!printed && conversationId && run.gemini.known.has(conversationId.toLowerCase())) conversationId = null;
      if (conversationId) this.send(run.owner, { type: 'conversation', sessionId: run.session.sessionId, runId: run.session.runId, conversationId: conversationId.toLowerCase() });
    }
    // A Hermes chat's program ended by itself mid-turn (`hermes acp` crashed or was ended outside Trace): its turn goes on in
    // the gateway, which is asked to stop it.
    if (run.chat && run.turnOpen && !run.stopping && run.hermesSession) this.cancelHermes(run.hermesSession, run.session.accountProfileId);
    run.finished = true; if (run.stall) clearTimeout(run.stall); run.chat?.close(); run.hermesWatch?.close(); run.hermesWatch = undefined; run.suggesting?.cancel(); run.suggesting = undefined; run.titling?.cancel(); run.titling = undefined;
    // A run being stopped lets go of its job once Stop has ended it (terminate), not before.
    if (run.job && !run.stopping) void this.dependencies.jobs?.drop(run.pty.pid);
    if (run.chat) { try { this.tables.ended(run.session.runId); } catch { /* The table is gone with it. */ } try { this.chains.ended(run.session.runId); } catch { /* The table is gone with it. */ } }
    this.flush(run);
    if (this.runs.get(run.session.sessionId) === run) this.runs.delete(run.session.sessionId);
    // A table's cap goes with its run whether or not the run took the routine's message; a lead's hold goes with it (its
    // table closed above, and so here too, should no table have said so).
    this.settleTable(run.session.runId);
    const cap = this.caps.get(run.session.sessionId); if ((cap?.sent || cap?.table) && cap.runId === run.session.runId) this.caps.delete(run.session.sessionId);
    const tail = exitTail(run.outputTail);
    // On POSIX a signalled exit reports code 0 plus the signal (OOM kill, crash); that is still a failure.
    const failed = (exitCode !== 0 || Boolean(signal)) && !run.stopping;
    if (failed && exitCode === 0 && signal) exitCode = 128 + signal;
    const diagnostic = failed ? `CLI exited with code ${exitCode}.${tail ? '\n' + this.namedAccount(run, tail) : ' No terminal error was reported. Try the CLI directly in PowerShell from this project folder.'}` : undefined;
    this.send(run.owner, { type: 'exit', ...(diagnostic ? { diagnostic } : {}), sessionId: run.session.sessionId, runId: run.session.runId, exitCode, signal });
    run.resolveExit();
  }

  /** An error with the account to sign in to, when it is about a sign-in. A Docker channel has a sign-in of its own. */
  private namedAccount(run: ManagedRun, error: string) { return run.session.docker ? error : this.dependencies.nameAccount?.(error, run.session) ?? error; }
  /** Whether `ended` came within `ms` (false when the program exited or the time passed first). */
  private async within(run: ManagedRun, ended: Promise<boolean>, ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([ended, run.exit.then(() => false), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); })]); } finally { clearTimeout(timer); }
  }
  /** Asks Hermes' gateway to stop this session's turn (not waited for). */
  private cancelHermes(sessionId: string, profile?: string) { try { this.dependencies.cancelHermes?.([sessionId], profile); } catch { this.dependencies.onEventError?.(); } }
  /** A Hermes chat's turn went out (`running`) or its answer came: main keeps the list of turns under way. */
  private hermesTurn(run: ManagedRun, sessionId: string, running: boolean) { run.hermesSession = sessionId; if (!running) { run.turnEnded?.(); run.turnEnded = undefined; } try { this.dependencies.hermesTurn?.(sessionId, running, run.session.accountProfileId); } catch { this.dependencies.onEventError?.(); } }

  private async terminate(run: ManagedRun): Promise<void> {
    const jobs = run.job ? this.dependencies.jobs : undefined;
    // A held terminal whose process id its holder could not say: no id is signalled
    // (never 0); its holder ends it.
    if (run.held && (!Number.isSafeInteger(run.pty.pid) || run.pty.pid <= 1)) {
      try { run.pty.kill(); } catch { /* Ended. */ }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ended = await Promise.race([run.exit.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), this.dependencies.stopDependencies?.waitMilliseconds ?? 5000); })]); clearTimeout(timer);
      if (!ended) { run.stopping = null; throw new HubError('STOP_FAILED', 'The channel did not stop. Its program may still be running in the background runner.'); }
      return;
    }
    // A custom agent's chat turn may outlive its program: Hermes Agent runs ACP turns in its gateway process, and one went on
    // for minutes after `hermes acp` was stopped (checked 2026-12-06; docs/hermes.md). Its turn is cancelled first, and its
    // end (the prompt's answer, `done`) waited for, up to CANCEL_WAIT_MS: Hermes' took 0.86 s, past the 300 ms Trace used to
    // wait (checked 2026-12-06). Not ended by then: Hermes' gateway is asked to stop it too. Each run waits on its own, so
    // quitting with several channels waits that bound once, not once per channel (stopOwner, dispose).
    if (run.chat && run.session.engine === 'custom' && !run.finished) {
      const ended = run.turnOpen ? new Promise<boolean>((resolve) => { run.turnEnded = () => resolve(true); }) : null;
      try { run.chat.interrupt('trace'); } catch { /* Stopped below anyway. */ }
      if (ended && !await this.within(run, ended, this.dependencies.turnEndMilliseconds ?? CANCEL_WAIT_MS) && run.hermesSession) this.cancelHermes(run.hermesSession, run.session.accountProfileId);
    }
    // A Hermes terminal mid-turn: its turn runs in the gateway too, and Ctrl+C is how its prompt stops one (prompt_toolkit's
    // c-c binding, hermes_cli/cli_tui_mixin.py; a draft in its box takes the first press). Checked live 2026-12-06: the
    // gateway's turn ended 0.27 s after it.
    else if (!run.chat && run.agentId === HERMES_ID && this.midTurn(run.session.sessionId)) {
      try { run.pty.write('\x03'); } catch { /* Stopped below anyway. */ }
      await this.within(run, new Promise<boolean>(() => {}), this.dependencies.turnEndMilliseconds ?? TERMINAL_INTERRUPT_MS);
    }
    try { this.dependencies.onStopping?.(run.session.engine); } catch { /* A note only. */ }
    try { if (await stopProcess(run.pty, run.exit, jobs ? { ...this.dependencies.stopDependencies, endJob: (pid) => jobs.kill(pid) } : this.dependencies.stopDependencies)) this.finish(run, 130); }
    catch (error) { run.stopping = null; throw error; }
    finally { if (jobs && run.finished) void jobs.drop(run.pty.pid); }
  }

  async stopOwner(owner: number) {
    for (const reservation of this.pending.values()) if (reservation.owner === owner) reservation.cancelled = true;
    const runs = this.active().filter((run) => run.owner === owner);
    const results = await Promise.allSettled(runs.map((run) => this.stop(owner, { sessionId: run.session.sessionId, runId: run.session.runId })));
    for (let index = 0; index < results.length; index++) {
      if (results[index].status === 'rejected') this.send(owner, { type: 'error', sessionId: runs[index].session.sessionId, runId: runs[index].session.runId, message: 'A CLI process could not be stopped. Check your system process manager.' });
    }
  }

  /**
   * Trace is quitting. Runs in the background runner are left running (released), unless `stopHeld` (the tray's Stop
   * all channels and quit); the next Trace takes them up again. Every other run is stopped. A released run stays here,
   * watched, so a quit the person then cancels (reopen) gives every channel back as it was.
   */
  async dispose(stopHeld = true) {
    this.closing = true;
    for (const reservation of this.pending.values()) reservation.cancelled = true;
    // A kept chat's suggestion run is Trace's own child, not the runner's: it stops with Trace.
    if (!stopHeld) for (const run of this.runs.values()) if (this.keeps(run) && !run.finished) { run.released = true; run.suggesting?.cancel(); run.suggesting = undefined; run.titling?.cancel(); run.titling = undefined; }
    await Promise.all([...new Set(this.active().map((run) => run.owner))].map((owner) => this.stopOwner(owner)));
  }
}
