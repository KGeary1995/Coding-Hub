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
export interface HermesGatewayDependencies {
  /** `hermes gateway attach --json`'s output (tests replace it). */
  attach?: (executable: Executable, env: Record<string, string>) => Promise<string>;
  /** Opens the WebSocket (tests replace it). */
  open?: (url: string, protocols: string[]) => Promise<GatewayConnection>;
  /** How long it all may take. */
  timeoutMs?: number;
}
/** The whole cancel's bound: attaching alone took about 2 s. */
export const GATEWAY_CANCEL_MS = 20_000;
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** Never starts a gateway (no `--start`): with none running, no turn can be. */
function attachOutput(executable: Executable, env: Record<string, string>): Promise<string> {
  return new Promise((resolve) => { execFile(executable.file, [...executable.prefixArgs, 'gateway', 'attach', '--json'], { cwd: probeDirectory(), env: { ...env, ...executable.extraEnv }, timeout: 30_000, maxBuffer: 64 * 1024, windowsHide: true }, (_error, stdout) => resolve(String(stdout ?? ''))); });
}
/** A JSON-RPC connection over the gateway's WebSocket (Node's own WebSocket). */
function openSocket(url: string, protocols: string[]): Promise<GatewayConnection> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols); let next = 0; const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
    const fail = (error: Error) => { for (const call of waiting.values()) call.reject(error); waiting.clear(); };
    socket.onerror = () => { reject(new Error('The gateway refused the connection.')); fail(new Error('The gateway connection failed.')); };
    socket.onclose = () => fail(new Error('The gateway closed the connection.'));
    socket.onmessage = (message) => { let frame: Record<string, unknown>; try { frame = record(JSON.parse(String(message.data))); } catch { return; } const call = waiting.get(frame.id as number); if (!call) return; waiting.delete(frame.id as number); if (frame.error) call.reject(new Error(String(record(frame.error).message ?? 'refused'))); else call.resolve(record(frame.result)); };
    socket.onopen = () => resolve({ rpc: (method, params) => new Promise((done, refuse) => { const id = ++next; waiting.set(id, { resolve: done, reject: refuse }); socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); }), close: () => { try { socket.close(); } catch { /* Closed. */ } } });
  });
}

/**
 * Stops the running turns of these sessions in Hermes' gateway. Returns the ids it stopped (none when no gateway runs or
 * none of them is running), or null when it could not tell (the gateway refused, or did not answer in time). Never throws.
 */
export async function cancelHermesTurns(executable: Executable, env: Record<string, string>, sessions: readonly string[], dependencies: HermesGatewayDependencies = {}): Promise<string[] | null> {
  const wanted = new Set(sessions); if (!wanted.size) return [];
  const stop = async (opened: (connection: GatewayConnection) => void): Promise<string[] | null> => {
    let attached: Record<string, unknown>; try { attached = record(JSON.parse((await (dependencies.attach ?? attachOutput)(executable, env)).trim().split('\n').pop() ?? '')); } catch { return null; }
    // No gateway runs: no turn can.
    if (attached.state === 'absent') return [];
    const url = typeof attached.url === 'string' && /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/i.test(attached.url) ? attached.url : null;
    const protocols = Array.isArray(attached.protocols) ? attached.protocols.filter((item): item is string => typeof item === 'string') : [];
    if (!url || !protocols.length) return null;
    const connection = await (dependencies.open ?? openSocket)(url, protocols); opened(connection);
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
