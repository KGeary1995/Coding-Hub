/**
 * What Trace and its connector relay (relay/, a Cloudflare Worker) say to each other: docs/plans/trace-connector.md.
 * Both sides use this file, so it has no imports and nothing of Node's or the browser's.
 */
/** 2: reading, messages and control. A relay and a Trace that differ here do not talk: the relay is published again. */
export const CONNECTOR_PROTOCOL = 2;
/** Where Trace connects on the relay; the MCP endpoint assistants use is `/mcp`. */
export const CONNECTOR_SOCKET_PATH = '/trace';
/** The largest message either side takes; a larger one closes the connection. */
export const CONNECTOR_MAX_MESSAGE = 256 * 1024;
/** How long an answer to the relay's challenge is taken, and how long a call or a code check may wait for Trace. */
export const CONNECTOR_CHALLENGE_MS = 30_000;
export const CONNECTOR_CALL_MS = 15_000;
/** The longest `wait_for_channel` waits before it says the agent is still working; the assistant then asks again. */
export const CONNECTOR_WAIT_SECONDS = 45;
/** The tools that wait for an agent or the person, or that Trace's window may take a while to carry out. */
const SLOW = ['wait_for_channel', 'check_request', 'send_message', 'start_channel', 'stop_channel', 'open_channel'];
/** How long the relay gives Trace for one tool. */
export const connectorCallMs = (tool: string) => CONNECTOR_CALL_MS + (SLOW.includes(tool) ? CONNECTOR_WAIT_SECONDS * 1000 : 0);
/** The longest message an assistant may write to an agent, in characters. */
export const CONNECTOR_MAX_TEXT = 4000;
/** How long a request waits for the person's yes, and how long "Don't ask me" lasts. */
export const CONNECTOR_ASK_MS = 10 * 60_000; export const CONNECTOR_UNASKED_MS = 7 * 24 * 60 * 60_000;
/** How long "Connect an assistant" lets a sign-in page open. */
export const CONNECTOR_WINDOW_MS = 5 * 60_000;
/** An assistant's access ends this long after it was given, however much it is used. */
export const CONNECTOR_GRANT_MS = 90 * 24 * 60 * 60_000;
/** Sent by Trace to keep the connection open; the relay answers without waking. */
export const CONNECTOR_PING = 'ping'; export const CONNECTOR_PONG = 'pong';

/** What Trace's key signs: the purpose, the relay's host (so another relay cannot pass the answer on) and its one-time challenge. */
export const challengeText = (host: string, nonce: string) => `trace-connector computer v${CONNECTOR_PROTOCOL}\n${host}\n${nonce}`;

/** The assistant that asks to sign in, as its own published document names it. */
export interface ConnectorClient { name: string; domain: string }
/** `now` is the relay's clock, so a `deadline` (its clock too) can be judged on a computer whose clock is off. */
export type RelayMessage =
  | { type: 'challenge'; protocol: number; nonce: string }
  | { type: 'ready'; now: number }
  | { type: 'call'; id: string; deadline: number; grant: string; tool: string; args: unknown }
  | { type: 'code'; id: string; deadline: number; code: string; client: ConnectorClient };
/** `grants`: every assistant Trace knows. The relay ends the sign-in of any other. */
export type TraceMessage =
  | { type: 'answer'; protocol: number; signature: string }
  | { type: 'window'; open: boolean }
  | { type: 'grants'; ids: string[] }
  | { type: 'result'; id: string; ok: true; value: unknown }
  | { type: 'result'; id: string; ok: false; code: string; message: string };

// --- Trace's own window: Settings → Phone and computers → Assistants

/** What an assistant may do in a project: nothing, read, or also write to its agents and start, stop and open them. */
export type ConnectorAccess = 'off' | 'read' | 'control';
/**
 * One assistant the person connected. `projects`: the folders whose channels it may see; none until the person adds one.
 * `control`: those of them where it may also act. `unasked`: where it does so without the person's yes, until when.
 * With its own `full`, that covers agents with Full access too; otherwise each of those is asked about.
 * `full`: it may act on agents with Full access. `alone` (“Works without me”): wherever it has control it acts without the
 * person's yes, on agents with Full access too, until they turn it off; `unasked` and `full` then wait unused.
 * `accounts`: the only accounts whose agents it is given (ConnectorAccount's ids), null for any. `ended`: its 90 days are over.
 */
export interface ConnectedAssistant { id: string; name: string; domain: string; added: string; lastUsed: string | null; projects: string[]; control: string[]; unasked: { directory: string; until: string; full: boolean }[]; full: boolean; alone: boolean; accounts: string[] | null; ended?: boolean }
/** An account agents run on, by the name the person gave it (Settings → Accounts), or Default: the sign-in a CLI has by itself. Never an email address. */
export interface ConnectorAccount { id: string; name: string; engine: 'claude' | 'codex' | 'gemini'; agent: string }
/** One thing an assistant asked for. `channel`: its number and name (CH3 Fix the login), where the tool is about one. `result`: `ok`, or what came of it. */
export interface ConnectorLogEntry { at: string; assistant: string; tool: string; channel: string | null; result: string }
/**
 * Something an assistant wants to do, waiting for the person: shown whole, in the window and on phones that may start and
 * stop agents. `level`: the agent's permission level in words, `full` when that is Full access. `state`: the channel's now.
 * `text`: the message, or the task's title and details, whole. `account`: whose account the agent runs on, by name.
 * `bot`: no assistant's, but an agent's in a channel (`assistant`: its label), to send a bot (`channel`) this text as the person (docs/bots.md, section 26).
 */
export interface ConnectorAsk { id: string; assistant: string; kind: 'message' | 'start' | 'stop' | 'open' | 'task' | 'bot'; project: string; channel: string | null; agent: string | null; account: string | null; level: string | null; full: boolean; state: string | null; text: string | null; at: string; expiresAt: string }
/** What a phone that may start and stop agents is told: whether assistants can reach Trace, which, and what waits (an agent's Send as me too, whether they can or not). Null where there is no connector and nothing waits. */
export interface RemoteAssistants { on: boolean; names: string[]; asks: ConnectorAsk[] }
/** A request in one line, and its button's word. */
export function askWords(ask: Pick<ConnectorAsk, 'assistant' | 'kind' | 'channel' | 'agent' | 'project'>): { title: string; yes: string; no: string } {
  const { assistant, channel, agent, project } = ask;
  switch (ask.kind) {
    case 'message': return { title: `${assistant} wants to message “${channel}”`, yes: 'Send', no: 'Don’t send' };
    case 'start': return { title: `${assistant} wants to start “${channel}”`, yes: 'Start', no: 'Don’t start' };
    case 'stop': return { title: `${assistant} wants to stop “${channel}”`, yes: 'Stop it', no: 'Leave it' };
    case 'open': return { title: `${assistant} wants to open a new ${agent} channel in ${project}`, yes: 'Open', no: 'Don’t open' };
    case 'bot': return { title: `${assistant} wants to send this to “${channel}” as you`, yes: 'Send as me', no: 'Cancel' };
    case 'task': return { title: `${assistant} wants to add a task to ${project}`, yes: 'Add', no: 'Don’t add' };
  }
}
/** How long a request's buttons wait once it is drawn, or has moved, so that a click meant for something else never answers it. */
export const CONNECTOR_ARM_MS = 1000;
/** Said above a text that may not fit: how much there is to read. */
export const askLength = (text: string) => `What it wrote, ${text.length.toLocaleString('en-US')} characters${text.length > 300 ? ': read it to the end' : ''}`;
export interface ConnectorStatus {
  /** Off for everyone until its security reviews are done: only a computer with the preview file has it. */
  preview: boolean;
  /** Whether this computer can encrypt the key. `enabled`: false is paused, too: nothing is connected or answered. */
  canEncrypt: boolean; enabled: boolean;
  /** It was on, and this version of Trace lets assistants do more than the person agreed to: off until they turn it on. */
  widened: boolean; host: string | null; publicKey: string | null;
  state: 'off' | 'connecting' | 'connected' | 'problem'; problem: string | null;
  /** While "Connect an assistant" is open: the code to type into its page. */
  signIn: { code: string; expiresAt: string } | null;
  /** The newest calls, newest first. `asks`: what waits for the person, oldest first. */
  log: ConnectorLogEntry[]; asks: ConnectorAsk[];
  accounts: ConnectorAccount[];
  assistants: ConnectedAssistant[]; projects: { directory: string; name: string; refusal: string | null }[];
}
export type ConnectorRequest =
  | { action: 'connector-status' }
  | { action: 'connector-key' }
  | { action: 'connector-address'; address: string }
  | { action: 'connector-enable'; enabled: boolean }
  | { action: 'connector-sign-in'; open: boolean }
  | { action: 'connector-project'; id: string; directory: string; access: ConnectorAccess }
  | { action: 'connector-unasked'; id: string; directory: string; on: boolean; /** For agents with Full access too. */ full?: boolean }
  | { action: 'connector-accounts'; id: string; accounts: string[] | null }
  | { action: 'connector-full'; id: string; on: boolean }
  | { action: 'connector-alone'; id: string; on: boolean }
  | { action: 'connector-decide'; id: string; allow: boolean }
  | { action: 'connector-disconnect'; id: string }
  | { action: 'connector-remove' };
