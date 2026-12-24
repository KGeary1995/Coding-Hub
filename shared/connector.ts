/**
 * What Trace and its connector relay (relay/, a Cloudflare Worker) say to each other: docs/plans/trace-connector.md.
 * Both sides use this file, so it has no imports and nothing of Node's or the browser's.
 */
/** 2: reading (step 3 of the design). A relay and a Trace that differ here do not talk: the relay is published again. */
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
/** How long the relay gives Trace for one tool. */
export const connectorCallMs = (tool: string) => CONNECTOR_CALL_MS + (tool === 'wait_for_channel' ? CONNECTOR_WAIT_SECONDS * 1000 : 0);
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

/** One assistant the person connected. `projects`: the folders whose channels it may see; none until the person adds one. */
export interface ConnectedAssistant { id: string; name: string; domain: string; added: string; lastUsed: string | null; projects: string[] }
/** One thing an assistant asked for. `channel`: its name, where the tool is about one. `result`: `ok`, or why it was refused. */
export interface ConnectorLogEntry { at: string; assistant: string; tool: string; channel: string | null; result: string }
export interface ConnectorStatus {
  /** Off for everyone until its security reviews are done: only a computer with the preview file has it. */
  preview: boolean;
  /** Whether this computer can encrypt the key. `enabled`: false is paused, too: nothing is connected or answered. */
  canEncrypt: boolean; enabled: boolean;
  /** It was on, and this version of Trace lets assistants see more than the person agreed to: off until they turn it on. */
  widened: boolean; host: string | null; publicKey: string | null;
  state: 'off' | 'connecting' | 'connected' | 'problem'; problem: string | null;
  /** While "Connect an assistant" is open: the code to type into its page. */
  signIn: { code: string; expiresAt: string } | null;
  /** The newest calls, newest first. */
  log: ConnectorLogEntry[];
  assistants: ConnectedAssistant[]; projects: { directory: string; name: string; refusal: string | null }[];
}
export type ConnectorRequest =
  | { action: 'connector-status' }
  | { action: 'connector-key' }
  | { action: 'connector-address'; address: string }
  | { action: 'connector-enable'; enabled: boolean }
  | { action: 'connector-sign-in'; open: boolean }
  | { action: 'connector-project'; id: string; directory: string; on: boolean }
  | { action: 'connector-disconnect'; id: string }
  | { action: 'connector-remove' };
