/**
 * Chat channels: Claude Code driven through its structured mode (`--print --input-format stream-json
 * --output-format stream-json`) instead of its terminal screen, so Trace draws the conversation itself, with images.
 * These are the events the host turns Claude's messages into, and the requests the window sends back.
 */
import type { PermissionLevel, SeatEngine } from './types';
import type { SeatReference, TableSeatState } from './table-seats';
import type { ChatCommand } from './chat-commands';
/**
 * Who stopped a reply: the person (Stop on the desktop or phone, or Esc), Discord's stop, or Trace itself (Claude refusing
 * a lower mode for a turn from Discord, a Round Table seat whose process ended). Only the person's own is "Stopped by you."
 */
export type StopBy = 'you' | 'discord' | 'trace';
/** How every chat stream ends a reply Stop ended (`done`'s error; Claude's, Codex's, Gemini's and ACP agents'). */
export const STOPPED = 'Stopped.';
/** What the thread says for a reply stopped by each. */
export const STOP_SAID: Record<StopBy, string> = { you: 'Stopped by you.', discord: 'Stopped from Discord.', trace: 'Stopped.' };
export interface ChatImage { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string }
export type ChatBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; id: string; name: string; input: Record<string, unknown> };
/**
 * A message from a resumed conversation's history, read from the CLI's own transcript. `thumbnails`: small copies of
 * the images of the newest messages with images (KEPT_THUMBNAIL_MESSAGES), when they could be made.
 */
export type ChatHistoryMessage = { role: 'user'; text: string; images: number; thumbnails?: string[] } | { role: 'assistant'; messageId: string; blocks: ChatBlock[] };
/**
 * The person's images as every device's thread shows them (after 1.60.0): the host makes a small JPEG data URL of each
 * (electron/services/chat/thumbnails.ts), at most THUMBNAIL_SIDE px on its long side and THUMBNAIL_BYTES, MAX_THUMBNAILS a
 * message. The full images go to the agent only. A phone or computer opening a chat later gets those of its newest
 * KEPT_THUMBNAIL_MESSAGES messages with images, KEPT_THUMBNAIL_DATA characters in all (chat-replay.ts, transcript.ts);
 * older ones say how many images there were.
 */
export const THUMBNAIL_SIDE = 640; export const THUMBNAIL_QUALITY = 80; export const THUMBNAIL_BYTES = 150 * 1024; export const MAX_THUMBNAILS = 10;
export const KEPT_THUMBNAIL_MESSAGES = 6; export const KEPT_THUMBNAIL_DATA = 2 * 1024 * 1024;
const THUMBNAIL_PREFIX = 'data:image/jpeg;base64,'; const THUMBNAIL_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const THUMBNAIL_URL_LENGTH = THUMBNAIL_PREFIX.length + Math.ceil(THUMBNAIL_BYTES / 3) * 4;
/** A thumbnail as the host makes it; anything else (from a linked computer on another version) is not shown. */
export const isThumbnail = (value: unknown): value is string => typeof value === 'string' && value.length <= THUMBNAIL_URL_LENGTH && THUMBNAIL_URL.test(value);
/** The thumbnails of a message that can be shown, at most MAX_THUMBNAILS: none when `value` is not a list of them. */
export const thumbnailsOf = (value: unknown): string[] => Array.isArray(value) ? value.filter(isThumbnail).slice(0, MAX_THUMBNAILS) : [];
/** A message's text with how many of its images are not shown ("[2 images]", or "[1 more image]" after those that are). */
export function withImageCount(text: string, images: unknown, shown = 0): string {
  const missing = (typeof images === 'number' && Number.isFinite(images) ? Math.floor(images) : 0) - shown; if (missing <= 0) return text;
  return `${text}${text ? '\n' : ''}[${shown ? `${missing} more` : missing} image${missing === 1 ? '' : 's'}]`;
}
export type ChatEvent =
  /** The conversation, model and display name of the applied reasoning effort when reported. */
  | { type: 'ready'; conversationId: string; model: string | null; effort?: string }
  /** Text streaming into the reply being written (`messageId` groups the pieces). */
  | { type: 'delta'; messageId: string; text: string }
  /** A finished assistant message: its text and the tools it calls. Replaces the streamed text for that message. */
  | { type: 'assistant'; messageId: string; blocks: ChatBlock[] }
  /** What a tool returned, shortened for display. */
  | { type: 'tool-result'; toolUseId: string; text: string; isError: boolean; image: boolean }
  /**
   * A step of a subagent's work (Claude chats): `parentId` is the id of the Agent call that started it, `index` the step's
   * place among that subagent's steps (from 0), so a thread that kept only the last ones knows how many came before.
   * A Trace that does not know it leaves the thread as it is.
   */
  | { type: 'subagent'; parentId: string; index: number; step: SubagentStep }
  /** Claude asks to use a tool the permission settings do not already allow. */
  | { type: 'permission'; requestId: string; toolName: string; description: string; input: Record<string, unknown>; canAllowEdits: boolean;
    /** The tool's own name when the name shown (Claude's display name) differs: a Round Table declines edits by either. */
    tool?: string;
    /** Codex or an ACP agent asks for more than to run this command in the chat's folder: another folder, the network or another computer, or something Trace does not know; or, for an edit, to write in a whole folder (Codex's grantRoot). */
    beyond?: true;
    /** The folders it says the command runs in (an ACP agent may say more than one), when that is not the chat's own folder alone. */
    folders?: string[];
    /** The tool call it asks about, where the CLI says (Claude's tool_use_id, an ACP agent's toolCallId): its card shows the answer. */
    toolUseId?: string }
  /**
   * The approval was answered (here, from another window, or by the run ending). `answers`: a Claude question's answers
   * (question text to answer, answersOf) when they were sent (after 1.62.0), so every window shows what was chosen.
   */
  | { type: 'permission-done'; requestId: string; skipped?: boolean; answers?: Record<string, string> }
  /** The reply finished: whether it ended in an error, and Claude's own error text then. */
  /** `open`: requests the agent still waits on after the reply (a background subagent's approval): their cards stay answerable. */
  /** `stopped`: who stopped it (interrupt's StopBy), when Stop ended it; its `error` is then STOPPED, as before 1.73. */
  | { type: 'done'; isError: boolean; error: string | null; open?: string[]; stopped?: StopBy }
  /**
   * A reply Trace did not ask for has ended: one Claude Code started by itself, when a background task of its own
   * finished and told it so. For the conversation's display only: it closes that reply and its "is working" line as
   * `done` does. It is no turn's end, so a Round Table does not move on it, no task is marked and no handoff is asked for.
   * A Trace that does not know it leaves the thread as it is.
   */
  | { type: 'settled'; open?: string[] }
  /** Something Claude reported that is worth a line in the thread (a refused tool, an API retry). */
  | { type: 'notice'; text: string }
  /** The agent refused a permission change: the level still in effect, which the window shows again. */
  | { type: 'permissions'; level: PermissionLevel }
  /** The agent took a change of model or effort (ModelChange) made while it runs: saved with the channel, and shown in its header. `next`: a reply is under way that goes on without it, so it begins with the next message (false: it has begun now). */
  | ({ type: 'model'; next?: boolean } & ModelChange)
  /**
   * The size of the context window Claude reported with a reply; the host keeps it with the run's usage (never sent on).
   * `used`: the tokens in it now, from an agent that reports both (an ACP `usage_update`: agy, from 1.47).
   */
  | { type: 'context-window'; size: number; used?: number }
  /**
   * What a custom agent reported over ACP (never agy's: Gemini's usage is read from its conversation files): `tokens`, a
   * turn's (the prompt response's `usage`, unstable in the spec), and `cost`, the session's so far in US dollars (a
   * `usage_update`'s `cost`). The host keeps them with the run's usage (never sent on).
   */
  | { type: 'agent-usage'; tokens?: { input: number; output: number; cached: number; cacheWrite: number; reasoning: number | null }; cost?: number; /** The model the session reports it is on when the turn ended (its own report, not what was asked for). */ model?: string }
  /**
   * The person's message as the agent received it (the window shows it already; it is kept in the run's history).
   * `thumbnails`: small copies of its images (after 1.60.0), for a thread that did not send it; missing when none could be made.
   */
  | { type: 'user'; text: string; images: number; thumbnails?: string[]; remote?: true }
  /**
   * A resumed conversation's earlier messages and tool results, sent once as it starts. `working`: a chat the background
   * runner kept while Trace was closed, taken up in the middle of a reply that goes on (docs/background-runner.md, section 10).
   */
  | { type: 'history'; messages: ChatHistoryMessage[]; results: Record<string, { text: string; isError: boolean; image: boolean }>; working?: true }
  /**
   * A predicted next message for the person once a reply has ended (from 1.60): Claude Code's own `prompt_suggestion`,
   * or one Trace asked a small model for (electron/services/chat/suggest.ts). Shown by the message box, never sent by
   * itself. `by`: the model Trace asked and the tokens it took, which the chat's usage counts.
   */
  | { type: 'suggestion'; text: string; by?: { model: string; tokens: number } }
  /**
   * What the conversation is about, in a few words: the sidebar's name for the channel (runtime/channel-topic.ts). Asked for by
   * Trace once a reply has ended (chat/topic.ts). For the window only: phones and linked computers get it as the channel's `topic`.
   */
  | { type: 'title'; text: string }
  /**
   * The slash commands the agent runs, as it lists them (shared/chat-commands.ts): Claude Code's when it starts and when
   * they change, an ACP agent's `available_commands_update`. For the list under the message box: sent on to phones and
   * linked computers too (from 1.86), which keep only the latest (ChatReplayBuffer). A Trace that does not know it leaves the thread as it is.
   */
  | { type: 'commands'; commands: ChatCommand[] }
  /**
   * The Round Table this chat leads changed (sent on the leading channel); null when it ended. `closed`: the person
   * closed it (from any window, phone or computer), so the lead forgets it and its partner is stopped; without it, one
   * of the runs ended and the table is seated again when both run.
   */
  | { type: 'table'; table: RoundTableState | null; closed?: true;
    /** Tasks from Tasks the host just removed from a hierarchy table without starting them (dropped, or the table closed): the window puts them back in To do. */
    discarded?: string[] };
export type ChatEnvelope = { sessionId: string; runId: string; event: ChatEvent };

/**
 * A Round Table: the person, Claude Code and Codex in one conversation. It is led by a chat channel (the one it was
 * started from); the other agent is a partner chat run in the same folder. Every message goes to both; then each sees
 * the other's answer for up to `rounds` rounds, ending sooner when both agree. The driver edits files; the reviewer
 * reads (Claude's plan mode, Codex's read-only sandbox).
 */
/** The default models of a hierarchy table's Claude seats (the person can change them on its bar). */
/** Each seat's model when it starts, unless changed under Models: the reviewer's too, so it does not inherit whatever Codex's own settings default to. */
export const HIERARCHY_MODELS = { planner: 'claude-fable-5-2', builder: 'claude-opus-5-5', reviewer: 'gpt-6.1-sol' } as const;
/** Reviewer models a hierarchy no longer uses: a reviewer saved with one starts on HIERARCHY_MODELS.reviewer instead. */
export const RETIRED_REVIEWER_MODELS: readonly string[] = ['gpt-6-astra'];
/**
 * A hierarchy Round Table's step (electron/services/chat/review-chain.ts): challenging (the reviewer, Codex, challenges
 * the plan before the person sees it) and plan-responding (the planner answers the challenges) come between planning
 * and plan-review.
 */
export type ChainStep = 'idle' | 'planning' | 'challenging' | 'plan-responding' | 'plan-review' | 'implementing' | 'reviewing' | 'fixing' | 'final' | 'final-fixing' | 'done' | 'needs-you' | 'stopped';
/**
 * Whether a hierarchy step comes at or after the final review: the final review itself, or a fix or review it sent back.
 * What the person writes then is a follow-up, which the planner plans again, never straight to the builder.
 */
export function late(chain: { finalRound: number }, step: ChainStep | null | undefined): boolean {
  return step === 'final' || step === 'final-fixing' || ((step === 'fixing' || step === 'reviewing') && chain.finalRound > 0);
}
/** One of the reviewer's challenges to a plan, and the planner's answer to it. */
export interface PlanChallenge { id: string; severity: 'high' | 'medium' | 'low'; text: string; answer?: 'accepted' | 'rejected'; reason?: string }
/** Where a hierarchy table's work stands, kept with the table so a restart can pick it up. */
export interface SavedChain { step: ChainStep; stoppedAt?: ChainStep; /** The seat that said TASK BLOCKED: the person's answer goes back to it, also after a restart. */ blocked?: 'planner' | 'builder' | 'reviewer';
  /** From 1.26, by session id: the seat that said TASK BLOCKED (`blocked` still names its kind, for a Trace before 1.26), and the seat whose turn the step is (or was, when stopped): with several challengers or reviewers they take the step one after another. */
  blockedSeat?: string; turnSeat?: string; task: string; plan: string; report: string; reviewRound: number; finalRound: number; verdict: 'approved' | 'changes' | null; note: string;
  /** The reviewer's challenges to this task's plan, with the planner's answers; and whether this task's plan was already challenged (once per task). */
  challenges?: PlanChallenge[]; challenged?: true;
  /** Present while the planner writes the plan again after the final review (the person wrote meanwhile): the final review's request, '' when it had none. */
  replan?: string;
  /** Present while the planner revises a plan the person sent back: what the person asked for (with their later replies). */
  revision?: string;
  /** Why the message waiting could not join the task when the planner would have planned again (too long, too many images); it waits until dropped. */
  held?: string;
  /** Tasks from Tasks that arrived while the table worked, in order: each starts once the task before it is approved. */
  nextTasks?: string[];
  /** The task's images, up to KEEP_IMAGES of base64, so a step continued after a restart still has them. */
  images?: ChatImage[] }
export interface RoundTableState {
  /** hierarchy: planner, builder and reviewer in fixed steps (from 1.17); absent: the discussion table. */
  kind?: 'hierarchy';
  /**
   * Every seat, the lead first, with its name, instructions and (hierarchy) duties (shared/table-seats.ts; from 1.26).
   * `partner` and `planner` stay filled for a phone or linked computer on an older Trace: the first other seat, and the
   * hierarchy's planner. `driverSeat`: the session of the discussion seat that edits files (`driver` is its engine).
   * At a hierarchy `rounds` is its review rounds.
   */
  seats?: TableSeatState[]; driverSeat?: string;
  /** The hierarchy's planner and final reviewer (a Claude chat); `partner` is its reviewer (Codex), who also challenges the plan. */
  planner?: { sessionId: string; runId: string; engine: 'claude' };
  chain?: SavedChain;
  /** A hierarchy table was stopped and a seat's interrupted turn has not ended yet: Continue waits for it. */
  stopping?: boolean;
  /** `gemini` from 1.28: a Gemini CLI seat can be the first other seat; `custom` from custom agents' phase 2. */
  partner: { sessionId: string; runId: string; engine: SeatEngine };
  /** `gemini` from 1.39: a Gemini seat can lead and edit. */
  driver: SeatEngine; rounds: number; round: number;
  /**
   * `work`: after a discussion everyone does their part, each seat but the lead in its own copy of the project, and the lead
   * combines them (from 1.95); absent, the driver works alone. `stage`: which of the two is under way, in phase `acting`.
   */
  work?: 'everyone'; stage?: 'parts' | 'combining';
  /** joining: the leading agent summarizes for the newcomer; answering: both answer the person; discussing: they answer each other. */
  /** `acting`: the discussion is over and the driver is carrying out what the person asked (from 1.29). */
  phase: 'joining' | 'answering' | 'discussing' | 'acting' | 'idle';
  /** The last discussion ended with both agents agreeing. */
  agreed: boolean;
  /** The review record: what the reviewer reported and what became of each (shared/findings.ts). Missing from Trace before 1.17. */
  findings?: import('./findings').Finding[];
  /** The text of a message waiting for the agents; after a restart it waits for the person to send or drop it. */
  waiting?: string; waitingKept?: boolean;
  /** Its images, when small enough to keep through a restart; otherwise how many would be lost. */
  waitingImages?: ChatImage[]; waitingImagesDropped?: number;
  /** What phones and linked computers get instead of waitingImages (forFollowers): how many there are, not their data. */
  waitingImageCount?: number;
  /**
   * A discussion seat's catch-up notes (the @name messages it was not sent, and a newcomer's summary), given with its
   * next message; kept with the table so a restart does not lose them (from 1.59.2). Not sent to phones (forFollowers).
   */
  missed?: MissedNotes[];
}
/** One seat's catch-up notes, by its session: at most MISSED_NOTES, each at most MISSED_NOTE_LENGTH characters. */
export interface MissedNotes { session: string; notes: string[] }
export const MISSED_NOTES = 4;
export const MISSED_NOTE_LENGTH = 40_000;
/** How many images a waiting message has: their data on the owning computer, only the count on a phone or linked computer. */
export const waitingImageCount = (table: Pick<RoundTableState, 'waitingImages' | 'waitingImageCount'> | undefined) => table?.waitingImages?.length ?? table?.waitingImageCount ?? 0;
/** The most final reviews of one task: two by themselves (FINAL_ROUNDS), then each Review again the person asks for (1.43.0). */
export const MAX_FINAL_ROUNDS = 5;
/** A model by its ID, an effort by its level (null: the model's own). What is left out stays as it is. Gemini's effort is part of its model's ID. */
export interface ModelChange { model?: string; effort?: string | null }
export type ChatRequest =
  | { action: 'send'; sessionId: string; runId: string; text: string; images: ChatImage[] }
  /** A file that is not on the computer that runs the chat (a phone's, a linked computer's, a paste): kept there, and answered with its path, which the message then names (attached-files.ts). */
  | { action: 'attach'; sessionId: string; runId: string; name: string; data: string }
  /** Compacts the conversation (1.43.0): Claude Code's /compact, Codex's thread/compact/start. Trace asks for it after an automatic handoff. */
  | { action: 'compact'; sessionId: string; runId: string }
  /** `answers`: an AskUserQuestion's answers, question text to the chosen labels or typed text (askedQuestions). */
  /** `reason`: with allow false, what the person wrote instead of answering (a Claude chat): Claude is told it. */
  | { action: 'answer'; sessionId: string; runId: string; requestId: string; allow: boolean; allowEdits?: boolean; answers?: Record<string, string>; reason?: string }
  | { action: 'interrupt'; sessionId: string; runId: string }
  /** What the agent may do without asking, from now on (this computer's window only). */
  | { action: 'permissions'; sessionId: string; runId: string; level: PermissionLevel }
  /** Another model or effort for a chat that runs (docs/reference.md, Reasoning effort): Claude Code from its next step, Codex and Gemini from the next message. */
  | ({ action: 'model'; sessionId: string; runId: string } & ModelChange)
  /** Seats a partner chat run (another engine, same folder) at this chat's Round Table. */
  | { action: 'table-open'; sessionId: string; runId: string; partner: { sessionId: string; runId: string }; driver: SeatEngine; rounds: number; findings?: import('./findings').Finding[]; waiting?: string; waitingImages?: ChatImage[]; missed?: MissedNotes[]; kind?: 'hierarchy'; planner?: { sessionId: string; runId: string }; chain?: SavedChain;
    /** From 1.26: every seat, the lead's own entry included (in any place), with what the person set for each; `partner` and `planner` are then not read. Absent: Claude Code with Codex, or planner, builder and reviewer, as before 1.26. */
    seats?: SeatReference[]; driverSeat?: string;
    /** A saved table seated again (after a restart, or a seat started again): both conversations resumed, so no joining summary. */
    rejoin?: true; work?: 'everyone' }
  /** A hierarchy table's plan: approve it (the builder starts), or send it back with what to change. */
  | { action: 'table-plan'; sessionId: string; runId: string; approve: boolean; note: string }
  /** Picks a stopped hierarchy table up at its step; `skipChallenge`: a stopped challenge is left out instead. */
  | { action: 'table-continue'; sessionId: string; runId: string; skipChallenge?: boolean }
  /** A hierarchy whose final review still asks for changes after its rounds: one more fix, review and final review (1.43.0). */
  | { action: 'table-review-again'; sessionId: string; runId: string }
  /** A message kept from before a restart: send it now, or drop it. */
  | { action: 'table-waiting'; sessionId: string; runId: string; send: boolean }
  /** Removes a task from Tasks waiting at a hierarchy table: the one at `index`, only if it still starts with `head`. */
  | { action: 'table-next-drop'; sessionId: string; runId: string; index: number; head: string }
  | { action: 'table-send'; sessionId: string; runId: string; text: string; images: ChatImage[] }
  /**
   * The automatic handoff of a discussion table's seat (from 1.47), on its own while the table rests: ask it to save its
   * handoff (its context is `percent` full), or compact its conversation once saved. Nothing is relayed to the others.
   */
  | { action: 'table-handoff'; sessionId: string; runId: string; seat: { sessionId: string; runId: string }; percent: number }
  | { action: 'table-compact'; sessionId: string; runId: string; seat: { sessionId: string; runId: string } }
  /** `seat`: the session of the seat that edits from now on (from 1.26; `driver`, its engine, is read only without it). */
  | { action: 'table-driver'; sessionId: string; runId: string; driver: SeatEngine; seat?: string }
  /**
   * The table's seats from now on (from 1.26): seats added (running chats in the same folder and window) or removed,
   * and each one's name, instructions and duties. Refused while the table works: a discussion table must be idle, a
   * hierarchy between tasks (idle or done) to add, remove or change duties, and at rest to change names or instructions.
   * The lead stays. Every seat is told about the table again with its next message.
   */
  | { action: 'table-seats'; sessionId: string; runId: string; seats: SeatReference[]; driverSeat?: string; work?: 'everyone' }
  | { action: 'table-rounds'; sessionId: string; runId: string; rounds: number }
  /** Stops both agents and the discussion; the table stays open. */
  | { action: 'table-stop'; sessionId: string; runId: string }
  | { action: 'table-close'; sessionId: string; runId: string };

/** The longest piece of a tool's output shown in the thread; the rest stays in Claude's own transcript. */
export const TOOL_RESULT_LIMIT = 4000;

/**
 * What a subagent did, under the Agent call that started it: what it wrote, a tool it called (its name and the one line
 * its card would show, not its input) or what a tool returned. Its thinking and its streamed text are not sent.
 */
export type SubagentStep =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; summary: string }
  | { kind: 'result'; toolUseId: string; text: string; isError: boolean };
/**
 * A subagent's steps are many and only glanced at, so they are kept smaller than the agent's own: each text or result at
 * most SUBAGENT_TEXT_LIMIT characters, a tool's summary SUBAGENT_SUMMARY_LIMIT, and a thread keeps a subagent's last
 * SUBAGENT_STEPS steps (a phone opening the chat later gets its last SUBAGENT_REPLAY_STEPS, chat-replay.ts).
 */
export const SUBAGENT_TEXT_LIMIT = 1000; export const SUBAGENT_SUMMARY_LIMIT = 300; export const SUBAGENT_STEPS = 200; export const SUBAGENT_REPLAY_STEPS = 20;
/** A tool's output cut to `limit` characters, saying how much more there was. */
export const shortenText = (value: string, limit = TOOL_RESULT_LIMIT) => value.length > limit ? value.slice(0, limit) + `\n… ${(value.length - limit).toLocaleString('en-US')} more characters` : value;

/** One line saying what a tool call does: the command, the file, the search, the address. */
/** `input` may be missing or not an object in an event from a linked computer on another version: read as none. */
export function toolSummary(name: string, given: unknown) {
  const input: Record<string, unknown> = given && typeof given === 'object' ? given as Record<string, unknown> : {};
  const value = (key: string) => typeof input[key] === 'string' ? input[key] as string : '';
  const short = (path: string) => path.split(/[\\/]/).slice(-3).join('/');
  // Codex's and Gemini CLI's commands are named Shell: in full too (a command cut at 120 characters is not one to approve).
  if ((name === 'Bash' || name === 'Shell') && (value('command') || value('CommandLine'))) return value('command') || value('CommandLine');
  // Codex's file-change approvals name the files (the description gives only their names, without folders).
  if (Array.isArray(input.files) && input.files.every((item) => typeof item === 'string')) return input.files.join('\n');
  if (['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name)) return short(value('file_path') || value('notebook_path'));
  if (name === 'Grep') return `${value('pattern')}${value('path') ? ` in ${short(value('path'))}` : ''}`;
  if (name === 'Glob') return value('pattern');
  if (name === 'WebFetch') return value('url');
  if (name === 'WebSearch') return value('query');
  if (name === 'Task' || name === 'Agent') return value('description');
  if (name === 'TodoWrite') return 'updates the task list';
  return Object.values(input).find((item): item is string => typeof item === 'string')?.slice(0, 120) ?? '';
}
/** Claude Code's own tools whose summary says what matters of them (an edit's changes are drawn beside it). */
const SUMMARIZED = ['Read', 'Edit', 'Write', 'MultiEdit', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'TodoWrite'];
/** What a command is given that a request to approve need not say: how long it may take, words on it, a Round Table's own marks. */
const COMMAND_ASIDES = ['description', 'timeout', 'timeout_ms', 'WaitMsBeforeAsync', 'toolSummary', 'panelReadDirectory', 'panelGitRead'];
/** Where a command of an ACP agent may say it runs (the request's `folders` tell it). */
export const FOLDER_KEYS = ['cwd', 'Cwd', 'workdir', 'working_dir', 'working_directory', 'workingDirectory', 'directory'];
/**
 * What a request to approve is for, in full: nobody says yes to what they were not shown. A command, with what else it is
 * given (that it runs outside Claude Code's sandbox), and the files of an edit as they are, Claude Code's own tools by their
 * summary, and any other (a server's, above all) with everything it was given. `claude`: the tool is Claude Code's; another
 * agent's of the same name may be anything. Its folder is the request's own (`folders`, `beyond`), which the caller says.
 */
export function toolRequest(name: string, given: unknown, claude: boolean) {
  const input: Record<string, unknown> = given && typeof given === 'object' ? given as Record<string, unknown> : {};
  const command = name === 'Bash' || name === 'Shell' ? input.command || input.CommandLine : undefined;
  if (typeof command === 'string' && command) {
    const more = Object.entries(input).filter(([key, value]) => value !== command && value != null && value !== '' && value !== false && !COMMAND_ASIDES.includes(key) && (claude || !FOLDER_KEYS.includes(key)));
    return more.length ? `${command}\n\n${more.map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n')}` : command;
  }
  if ((name === 'File changes' && Array.isArray(input.files)) || (claude && SUMMARIZED.includes(name))) return toolSummary(name, input);
  return Object.keys(input).length ? JSON.stringify(input, null, 1) : '';
}

/** An interactive agent question: its options, and whether several may be chosen. */
export interface ChatQuestion { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean; other?: false }
/** How many questions an answer may carry, and how long each question and answer may be (shared/schemas.ts chatRequestSchema). */
export const MAX_QUESTIONS = 10; export const MAX_QUESTION_TEXT = 2000; export const MAX_ANSWER_TEXT = 4000;
/**
 * The questions of an approval that is Claude Code's AskUserQuestion, or null for any other. Claude Code 2.1.335 asks
 * them as a `can_use_tool` request (even in bypassPermissions, with `requires_user_interaction`), and takes the person's
 * choice back as `updatedInput.answers`, question text to answer (checked 2026-12-03). Allowed with the input unchanged,
 * Claude was told "The user did not answer the questions." Read defensively: the input comes from the CLI.
 */
export function askedQuestions(toolName: string, input: unknown): ChatQuestion[] | null {
  if (toolName !== 'AskUserQuestion' || !input || typeof input !== 'object') return null;
  const raw = (input as { questions?: unknown }).questions; if (!Array.isArray(raw) || !raw.length) return null;
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  const questions = raw.slice(0, MAX_QUESTIONS).map((item) => { const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>; return { question: text(entry.question).slice(0, MAX_QUESTION_TEXT), header: text(entry.header), ...(entry.other === false ? { other: false as const } : {}), multiSelect: entry.multiSelect === true, options: (Array.isArray(entry.options) ? entry.options : []).map((option) => { const value = (option && typeof option === 'object' ? option : {}) as Record<string, unknown>; return { label: text(value.label), description: text(value.description) }; }).filter((option) => option.label) }; });
  return questions.every((item) => item.question) ? questions : null;
}
/** A question's answers as a thread keeps them: text only, MAX_QUESTIONS of them within the limits (another computer may run another version); undefined for none. */
export function answersOf(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const kept = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[0].length > 0 && entry[0].length <= MAX_QUESTION_TEXT).slice(0, MAX_QUESTIONS);
  return kept.length ? Object.fromEntries(kept.map(([question, answer]) => [question, answer.slice(0, MAX_ANSWER_TEXT)])) : undefined;
}


/** Starts of the prompts Trace itself sends a hierarchy Round Table's builder (review-chain.ts, round-table.ts); a person's own "[WIP] …" message is not one. */
const TRACE_PROMPT = /^\[(Step: |Trace Round Table|The person answers\])/;
export function isTracePrompt(text: string): boolean { return TRACE_PROMPT.test(text); }

/**
 * Side chats (T3 Code's `/btw`): a quick question asked with a chat's conversation in view, on a copy of it, so the
 * conversation itself never sees it. Their runs are named `side-…`: they have no channel, and the window keeps their threads apart.
 */
export const SIDE_CHAT_PREFIX = 'side-';
export const isSideChat = (sessionId: string) => sessionId.startsWith(SIDE_CHAT_PREFIX);
/** Whether a run's settings are a side chat's: a copy of a Claude conversation or of a Codex thread (`forkOf`). */
export const isSideConfig = (config: object): boolean => 'forkOf' in config && Boolean(config.forkOf);
/** The question of a message typed as `/btw <question>` ('' for `/btw` alone, which opens an empty side chat), or null for any other message. */
export function sideQuestion(text: string): string | null { const match = /^\/btw(?:\s+([\s\S]*))?$/i.exec(text.trim()); return match ? (match[1] ?? '').trim() : null; }
/** The longest suggested reply shown: a suggestion is one short line, so a longer one is cut there. */
export const SUGGESTION_LENGTH = 300;
/**
 * A suggested reply as the message box shows it: its first line, without wrapping quotes, at most SUGGESTION_LENGTH
 * characters; null when nothing is left. Read defensively: it comes from a model.
 */
export function cleanSuggestion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = value.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? '';
  const text = line.replace(/^(["'`])(.*)\1$/, '$2').replace(/^[“‘](.*)[”’]$/, '$1').trim();
  return text ? text.slice(0, SUGGESTION_LENGTH) : null;
}

/** What Add to chat sends the conversation: the side question and its answer, as the person's own message. */
export function fromSideQuestion(question: string, answer: string): string { return `From a side question: ${question.trim()}\n\n${answer.trim()}`; }
