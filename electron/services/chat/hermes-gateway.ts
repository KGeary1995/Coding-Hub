import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Executable } from '../cli/discovery';
import { probeDirectory } from '../cli/discovery';

/**
 * Hermes Agent's gateway (docs/hermes.md, Stop). Hermes 0.23.6 runs every turn in its gateway process (`hermes gateway
 * run`); `hermes acp` and `hermes chat --cli` are only its viewers, and a viewer that ends leaves its turn running there.
 * Hermes has no CLI command that stops a turn, but `hermes gateway attach --json` hands a local client the gateway's
 * WebSocket and a single-use ticket for it (it expires after 30 seconds), and the gateway's own API lists its live
 * sessions (`session.list`) and stops a turn (`session.interrupt`, with the turn's execution generation, read with
 * `session.resume`): what Hermes' own ACP adapter calls (acp_adapter/gateway_server.py). Trace uses it only for the
 * sessions of its own chats, by id, and keeps the ticket in memory only. Checked live 2026-12-06: attaching took about 2 s.
 */

export interface GatewayConnection { rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>; close(): void }
/** A session event the gateway sends every viewer of a session (`{ type, session_id, payload }`, tui_gateway/contracts/events.py). */
export type GatewayEventListener = (type: string, sessionId: string, payload: Record<string, unknown>) => void;
export interface HermesGatewayDependencies {
  /** `hermes gateway attach --json`'s output (tests replace it). */
  attach?: (executable: Executable, env: Record<string, string>) => Promise<string>;
  /** Opens the WebSocket (tests replace it). `onEvent` gets the session events sent on it. */
  open?: (url: string, protocols: string[], onEvent?: GatewayEventListener) => Promise<GatewayConnection>;
  /** How long it all may take. */
  timeoutMs?: number;
}
/** The whole cancel's bound: attaching alone took about 2 s. */
export const GATEWAY_CANCEL_MS = 20_000;
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Never starts a gateway (no `--start`): with none running, no turn can be, and Trace never leaves one running by itself. */
function attachOutput(executable: Executable, env: Record<string, string>): Promise<string> {
  return new Promise((resolve) => { execFile(executable.file, [...executable.prefixArgs, 'gateway', 'attach', '--json'], { cwd: probeDirectory(), env: { ...env, ...executable.extraEnv }, timeout: 30_000, maxBuffer: 64 * 1024, windowsHide: true }, (_error, stdout) => resolve(String(stdout ?? ''))); });
}
/**
 * A JSON-RPC connection over the gateway's WebSocket (Node's own WebSocket). Session events go to `onEvent`. The
 * gateway's own requests (`sudo`, `secret`, `clarify`: a frame with a method and an id) are never answered here: it sends
 * them to every viewer of the session and takes the first answer, and an error answer would count as the person's
 * refusal (gateway/session_server_requests.py), so the chat that asked (`hermes acp`) is left to answer them.
 */
function openSocket(url: string, protocols: string[], onEvent?: GatewayEventListener): Promise<GatewayConnection> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols); let next = 0; const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
    const fail = (error: Error) => { for (const call of waiting.values()) call.reject(error); waiting.clear(); };
    socket.onerror = () => { reject(new Error('The gateway refused the connection.')); fail(new Error('The gateway connection failed.')); };
    socket.onclose = () => fail(new Error('The gateway closed the connection.'));
    socket.onmessage = (message) => {
      let frame: Record<string, unknown>; try { frame = record(JSON.parse(String(message.data))); } catch { return; }
      if (frame.method === 'event') { const params = record(frame.params); if (typeof params.type === 'string') try { onEvent?.(params.type, typeof params.session_id === 'string' ? params.session_id : '', record(params.payload)); } catch { /* A listener's failure is not the connection's. */ } return; }
      if (frame.method !== undefined) return;
      const call = waiting.get(frame.id as number); if (!call) return; waiting.delete(frame.id as number); if (frame.error) call.reject(new Error(String(record(frame.error).message ?? 'refused'))); else call.resolve(record(frame.result));
    };
    socket.onopen = () => resolve({ rpc: (method, params) => new Promise((done, refuse) => { const id = ++next; waiting.set(id, { resolve: done, reject: refuse }); socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); }), close: () => { try { socket.close(); } catch { /* Closed. */ } } });
  });
}

/**
 * What the running gateway offers (`runtime.describe`: its capabilities, and the sources and parameters `session.create`
 * takes), and whether it runs older code than the `hermes` program (`endpoint.code_sha` against `client_code_sha` in
 * `gateway attach`'s answer): a gateway left running through `hermes update` serves the code it started with
 * (gateway/code_skew.py), until `hermes gateway restart`. A parameter is sent only when the gateway lists it (docs/hermes.md,
 * Version guard): an older gateway refuses a `session.create` with one it does not know.
 */
export interface GatewayOffer { capabilities: string[]; sources: string[]; parameters: string[]; stale: boolean }
export const offers = (offer: GatewayOffer, ...parameters: string[]) => parameters.every((name) => offer.parameters.includes(name));
/** The words Trace says when the gateway runs older code than the installed Hermes. */
export const STALE_GATEWAY = "Hermes' gateway still runs the code it started with, older than the Hermes installed now (after hermes update). Restart it with: hermes gateway restart";
/** `gateway attach`'s answer, read: the address when it is on this computer, and the code each side runs. Null when it cannot be used. */
export function readAttach(output: string): { absent: true } | { url: string; protocols: string[]; stale: boolean } | null {
  let attached: Record<string, unknown>; try { attached = record(JSON.parse(output.trim().split('\n').pop() ?? '')); } catch { return null; }
  // No gateway runs: nothing runs in one.
  if (attached.state === 'absent') return { absent: true };
  const url = typeof attached.url === 'string' && /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/i.test(attached.url) ? attached.url : null;
  const protocols = strings(attached.protocols);
  if (!url || !protocols.length) return null;
  const gateway = record(attached.endpoint).code_sha; const program = attached.client_code_sha;
  return { url, protocols, stale: typeof gateway === 'string' && typeof program === 'string' && Boolean(gateway) && Boolean(program) && gateway !== program };
}
/**
 * Attaches to the running gateway (never starting one) and reads what it offers. 'absent' when none runs; null when it
 * could not be used (refused, not on this computer, an older Hermes without `runtime.describe`). The caller closes it.
 */
export async function openGateway(executable: Executable, env: Record<string, string>, dependencies: HermesGatewayDependencies = {}, onEvent?: GatewayEventListener): Promise<{ connection: GatewayConnection; offer: GatewayOffer } | 'absent' | null> {
  const read = readAttach(await (dependencies.attach ?? attachOutput)(executable, env)); if (!read) return null; if ('absent' in read) return 'absent';
  const connection = await (dependencies.open ?? openSocket)(read.url, read.protocols, onEvent);
  try { const described = await connection.rpc('runtime.describe', {}); const create = record(described.session_create); return { connection, offer: { capabilities: strings(described.capabilities), sources: strings(create.sources), parameters: strings(create.parameters), stale: read.stale } }; }
  catch { connection.close(); return null; }
}

/**
 * A second viewer of a Hermes chat's session (docs/hermes.md, Gateway viewer): `session.resume` attaches another
 * subscriber to the session `hermes acp` drives (the ACP session id is the gateway's), whose events (`session.usage` with
 * the model that answered and any fallback, `subagent.*`) ACP does not carry. `onEvent` gets that session's events, then
 * once `trace.stats` (`session.stats`: the session's counters before Trace's next turn) and, when the gateway runs older
 * code than the program, `trace.stale`. Checked live 2026-12-07 with 0.23.6: a second viewer of an ACP session got its
 * `session.usage`, `message.complete` and reasoning events, and a viewer that attached after `hermes acp` was ended got the
 * rest of that turn. It never answers the gateway's requests (openSocket) and never starts a gateway. `close` detaches.
 */
/**
 * `listener`, telling `up` once, when the watched session's first stats come (watchHermesSession sends them once the
 * gateway answered): main.ts reads Nous Portal's plan then, instead of at the next five minutes.
 */
export function onGatewayUp(listener: (type: string, payload: Record<string, unknown>) => void, up: () => void) {
  let told = false;
  return (type: string, payload: Record<string, unknown>) => { if (type === 'trace.stats' && !told) { told = true; up(); } listener(type, payload); };
}

export function watchHermesSession(executable: Executable, env: Record<string, string>, sessionId: string, onEvent: (type: string, payload: Record<string, unknown>) => void, dependencies: HermesGatewayDependencies = {}): { close(): void } {
  let closed = false; let connection: GatewayConnection | null = null; let subscription = '';
  const close = () => { if (!connection) return; const open = connection; connection = null; if (subscription) void open.rpc('session.detach', { session_id: sessionId, subscription_id: subscription }).catch(() => {}).finally(() => open.close()); else open.close(); };
  void (async () => {
    const opened = await openGateway(executable, env, dependencies, (type, id, payload) => { if (!closed && id === sessionId) onEvent(type, payload); }).catch(() => null);
    if (!opened || opened === 'absent') return;
    connection = opened.connection; if (closed) return close();
    const resumed = await opened.connection.rpc('session.resume', { session_id: sessionId, omit_messages: true });
    subscription = typeof resumed.subscription_id === 'string' ? resumed.subscription_id : ''; if (closed) return close();
    if (opened.offer.stale) onEvent('trace.stale', {});
    onEvent('trace.stats', await opened.connection.rpc('session.stats', { session_id: sessionId }).catch(() => ({})));
  })().catch(() => close());
  return { close() { closed = true; close(); } };
}

/**
 * Stops the running turns of these sessions in Hermes' gateway. Returns the ids it stopped (none when no gateway runs or
 * none of them is running), or null when it could not tell (the gateway refused, or did not answer in time). Never throws.
 */
export async function cancelHermesTurns(executable: Executable, env: Record<string, string>, sessions: readonly string[], dependencies: HermesGatewayDependencies = {}): Promise<string[] | null> {
  const wanted = new Set(sessions); if (!wanted.size) return [];
  const stop = async (opened: (connection: GatewayConnection) => void): Promise<string[] | null> => {
    const read = readAttach(await (dependencies.attach ?? attachOutput)(executable, env)); if (!read) return null;
    // No gateway runs: no turn can.
    if ('absent' in read) return [];
    const connection = await (dependencies.open ?? openSocket)(read.url, read.protocols); opened(connection);
    const listed = await connection.rpc('session.list', { scope: 'live', limit: 200 });
    const running = (Array.isArray(listed.sessions) ? listed.sessions : []).map(record).flatMap((row) => row.running === true && typeof row.session_id === 'string' && wanted.has(row.session_id) ? [row.session_id] : []);
    const stopped: string[] = [];
    for (const id of running) {
      try {
        // The turn's execution generation: the gateway refuses a stop for any other, so a later turn is never stopped.
        const snapshot = await connection.rpc('session.resume', { session_id: id, omit_messages: true });
        if (snapshot.running !== true || typeof snapshot.execution_generation !== 'number') continue;
        await connection.rpc('session.interrupt', { session_id: id, execution_generation: snapshot.execution_generation }); stopped.push(id);
      } catch { /* Ended meanwhile (stale_generation), or refused: the next is tried. */ }
    }
    return stopped;
  };
  const work = async () => { let connection: GatewayConnection | null = null; try { return await stop((opened) => { connection = opened; }); } finally { (connection as GatewayConnection | null)?.close(); } };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work().catch(() => null), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), dependencies.timeoutMs ?? GATEWAY_CANCEL_MS); })]); }
  finally { clearTimeout(timer); }
}

/**
 * The Hermes chat sessions with a turn under way, kept on disk (`hermes-turns.json` in Trace's storage) so that a turn
 * Trace could not stop (it crashed or was ended, or `hermes acp` died) is stopped through the gateway when Trace next
 * starts. Only sessions Trace's own chats sent a prompt in are listed; each leaves the list when its turn ends.
 */
export class HermesTurnLedger {
  constructor(private file: string) {}
  list(): string[] { try { const value = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && /^[\w.:-]{1,200}$/.test(id)).slice(0, 200) : []; } catch { return []; } }
  started(id: string) { const ids = this.list(); if (!ids.includes(id)) this.write([...ids, id]); }
  ended(ids: readonly string[]) { const now = this.list(); const left = now.filter((id) => !ids.includes(id)); if (left.length !== now.length) this.write(left); }
  /** Written whole and renamed into place, so a crash leaves the old list or the new one. */
  private write(ids: string[]) {
    try { if (!ids.length) { fs.rmSync(this.file, { force: true }); return; } fs.mkdirSync(path.dirname(this.file), { recursive: true }); const temporary = `${this.file}.${process.pid}.tmp`; fs.writeFileSync(temporary, JSON.stringify(ids), { mode: 0o600 }); fs.renameSync(temporary, this.file); }
    catch { /* Not kept: such a turn is not stopped after a restart. */ }
  }
}
