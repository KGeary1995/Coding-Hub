import net from 'node:net';
import tls from 'node:tls';
import { z } from 'zod';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';
import { MAX_DISPLAYS, SCREEN_SERVICE_PATH, type ScreenCredentials, type ScreenEvent, type ScreenKind, type ScreenOpened } from '../../../shared/screen';
import { OTHER_COMPUTERS_PLACE } from '../../../shared/settings-index';

const FILE = 'screen-sharing.json';
const MAX_STREAMS = 4;
const CONNECT_TIMEOUT = 10000;
/**
 * How long a Trace screen service may take to answer once connected. It answers when its capture has started, which it
 * gives up on after 20 seconds (OPEN_TIMEOUT in screen-service-server.ts): wait longer than that, so its own reason arrives.
 */
export const ANSWER_TIMEOUT = 30000;
/** Passwords are stored only as the OS encrypts them (DPAPI on Windows, the Keychain on a Mac): `password` is that ciphertext. */
const savedSchema = z.record(z.uuid(), z.object({ username: z.string().min(1).max(256), password: z.string().min(1).max(16384) }).strict());
/** Electron's safeStorage, behind an interface so tests need no Electron. */
export interface SecretCipher { available(): boolean; encrypt(text: string): string; decrypt(value: string): string }
/**
 * Where a linked computer's screen is: its Trace screen service (Windows), reached at its remote's address with the
 * link key, and its system's screen-sharing server (macOS Screen Sharing) on its Tailscale name. Either may be absent.
 */
export interface ScreenTarget { name: string; trace: { url: string; token: string } | null; system: { host: string; port: number } | null }
/** `ready` once its listeners are attached; until then a close ends it here. */
/** `abort`: closing it while it is still connecting closes the connection being made too, at once. */
interface Stream { socket: net.Socket; owner: number; name: string; closing: boolean; ready: boolean; abort: AbortController }
/** The connection was closed here while it was being made: nothing else is tried. */
class Aborted extends Error {}
/** The other computer's screen service answered but refused: say why, rather than try its system's. */
class Refused extends Error {}
/**
 * Why a phone's screen did not open, for the phone (GET /api/phone-screen-problem): what Trace or the screen service
 * said, written for people; anything else (a socket's `connect ECONNREFUSED 127.0.0.1:…`) is not passed on as is.
 */
export function screenProblem(error: unknown): string {
  return (error instanceof HubError || error instanceof Refused || error instanceof Aborted) && error.message ? error.message.slice(0, 500) : 'The screen service did not answer.';
}

/** A linked computer's Tailscale name, the only place a system screen connection may go (never a name the window supplies). */
export function screenHost(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const host = new URL(url).hostname.toLowerCase();
  return host.endsWith('.ts.net') ? host : null;
}

function connectError(name: string, code: string | undefined): string {
  if (code === 'ECONNREFUSED') return `Screen sharing is off on ${name}. On a Mac, turn on System Settings → General → Sharing → Screen Sharing. On Windows, in Trace there, turn on ${OTHER_COMPUTERS_PLACE} → Share this screen.`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `${name}'s Tailscale name could not be found. Check that Tailscale is connected on this computer.`;
  if (code === 'TIMEOUT' || code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return `${name} is not reachable. Check that it is on and connected to Tailscale.`;
  return `Could not reach ${name}'s screen${code ? ` (${code})` : ''}.`;
}

function connected(socket: net.Socket, event: 'connect' | 'secureConnect') {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), CONNECT_TIMEOUT);
    socket.once(event, () => { clearTimeout(timer); resolve(); });
    socket.once('error', (error) => { clearTimeout(timer); reject(error); });
    socket.once('close', () => { clearTimeout(timer); reject(Object.assign(new Error('closed'), { code: 'CLOSED' })); });
  });
}

/**
 * Opens the Trace screen service on that computer: an HTTP request upgraded to the VNC stream, with the link key. It
 * resolves with the socket and any VNC bytes that came with the answer. Refused (401, 403, 503) means the service is
 * there and said no, as does no answer in time; anything else (Trace there is older, or the computer is a Mac) means
 * there is no such service.
 */
export async function openTraceScreen(name: string, url: string, token: string, answerTimeout = ANSWER_TIMEOUT, display = 0, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<{ socket: net.Socket; head: Buffer; displays?: number; display?: number }> {
  const address = new URL(url); const secure = address.protocol === 'https:';
  const socket = secure ? tls.connect({ host: address.hostname, port: Number(address.port) || 443, servername: address.hostname }) : net.connect({ host: address.hostname, port: Number(address.port) || 80 });
  socket.on('error', () => { /* Reported below. */ });
  // Closed while connecting or waiting for the answer: the socket goes at once, rather than when the answer comes.
  const abort = () => socket.destroy(); signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) throw new Aborted('The screen connection was closed.');
    await connected(socket, secure ? 'secureConnect' : 'connect');
    socket.write(`GET ${SCREEN_SERVICE_PATH}${display ? `?display=${display}` : ''} HTTP/1.1\r\nHost: ${address.host}\r\nAuthorization: Bearer ${token}\r\n${Object.entries(headers).map(([key, value]) => `${key}: ${value.replace(/[\r\n]/g, '')}\r\n`).join('')}Connection: Upgrade\r\nUpgrade: trace-screen\r\n\r\n`);
    const answer = await new Promise<Buffer>((resolve, reject) => {
      let received = Buffer.alloc(0); let done = false;
      const finish = (error?: Error) => { if (done) return; done = true; clearTimeout(timer); socket.off('data', data); socket.off('close', end); if (error) reject(error); else resolve(received); };
      // Something is there and took the request but did not answer: that is a screen service starting slowly or stuck,
      // not a computer without one, so say so rather than try its system's screen sharing (which Windows has none of).
      const timer = setTimeout(() => finish(new Refused(`${name} did not start sharing its screen in time. Try Reconnect. If it keeps happening, turn ${OTHER_COMPUTERS_PLACE} → Share this screen off and on again there.`)), answerTimeout);
      const data = (chunk: Buffer) => {
        received = Buffer.concat([received, chunk]); const split = received.indexOf('\r\n\r\n'); if (split < 0) return;
        // A refusal carries its reason as JSON: wait for all of it (Content-Length) before reading it.
        const head = received.toString('latin1', 0, split); const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]);
        const length = Number(/\r\ncontent-length: *(\d+)/i.exec(head)?.[1] ?? 0);
        if (status === 101 || received.length >= split + 4 + length) finish();
      };
      const end = () => finish();
      socket.on('data', data); socket.once('close', end);
    });
    const split = answer.indexOf('\r\n\r\n'); const status = split < 0 ? 0 : Number(/^HTTP\/1\.1 (\d{3})/.exec(answer.toString('latin1', 0, split))?.[1]);
    if (status === 101) {
      // A service that can show one display says how many it has and which it shows; an older one says neither.
      const header = (field: string) => { const value = Number(answer.toString('latin1', 0, split).split('\r\n').find((line) => line.toLowerCase().startsWith(`${field}:`))?.slice(field.length + 1).trim()); return Number.isInteger(value) && value >= 0 && value <= MAX_DISPLAYS ? value : undefined; };
      const displays = header('x-trace-displays'); const shown = header('x-trace-display');
      return { socket, head: answer.subarray(split + 4), ...(displays !== undefined ? { displays } : {}), ...(shown !== undefined ? { display: shown } : {}) };
    }
    if (status === 401 || status === 403 || status === 503) {
      let message = `${name} refused to share its screen.`;
      try { message = (JSON.parse(answer.subarray(split + 4).toString('utf8')) as { error?: string }).error || message; } catch { /* Not JSON. */ }
      throw new Refused(message);
    }
    throw new Error(`No screen service (${status || 'no answer'}).`);
  } catch (error) { socket.destroy(); throw signal?.aborted ? new Aborted('The screen connection was closed.') : error; }
  finally { signal?.removeEventListener('abort', abort); }
}

/**
 * Carries a linked computer's screen-sharing connection (VNC) for the window, which runs the viewer (noVNC): the
 * window cannot open network connections itself, and may reach only linked computers' screens.
 */
export class ScreenSharing {
  private streams = new Map<string, Stream>();
  constructor(private root: string, private target: (id: string) => ScreenTarget | null, private emit: (owner: number, event: ScreenEvent) => void, private cipher: SecretCipher, private answerTimeout = ANSWER_TIMEOUT) {}

  async open(owner: number, id: string, streamId: string, display = 0): Promise<ScreenOpened> {
    const target = this.target(id);
    if (!target || (!target.trace && !target.system)) throw new HubError('SCREEN_UNKNOWN', `That computer is not linked, or has no Tailscale address. Open ${OTHER_COMPUTERS_PLACE}.`);
    if (this.streams.has(streamId)) throw new HubError('SCREEN_STREAM', 'That screen connection is already open.');
    if (this.streams.size >= MAX_STREAMS) throw new HubError('SCREEN_LIMIT', 'Close another screen before opening this one.');
    const stream: Stream = { socket: new net.Socket(), owner, name: target.name, closing: false, ready: false, abort: new AbortController() }; this.streams.set(streamId, stream);
    let kind: ScreenKind = 'trace'; let head: Buffer = Buffer.alloc(0); let chosen: { displays?: number; display?: number } = {};
    try {
      // Trace's own screen service first (Windows). Where there is none (a Mac), its own Screen Sharing.
      let opened: Awaited<ReturnType<typeof openTraceScreen>> | null = null;
      if (target.trace) try { opened = await openTraceScreen(target.name, target.trace.url, target.trace.token, this.answerTimeout, display, {}, stream.abort.signal); } catch (error) { if (error instanceof Refused || error instanceof Aborted || !target.system) throw error; }
      if (opened) { stream.socket = opened.socket; head = opened.head; chosen = { ...(opened.displays !== undefined ? { displays: opened.displays } : {}), ...(opened.display !== undefined ? { display: opened.display } : {}) }; }
      else {
        if (stream.abort.signal.aborted) throw new Aborted('The screen connection was closed.');
        kind = 'system'; stream.socket = net.connect({ host: target.system!.host, port: target.system!.port });
        const socket = stream.socket; stream.abort.signal.addEventListener('abort', () => socket.destroy(), { once: true }); await connected(socket, 'connect');
      }
      if (this.streams.get(streamId) !== stream) throw new HubError('SCREEN_CLOSED', 'That screen connection has closed.');
    } catch (error) {
      if (this.streams.get(streamId) === stream) this.streams.delete(streamId); stream.socket.destroy();
      if (error instanceof HubError) throw error;
      throw new HubError('SCREEN_CONNECT', error instanceof Refused ? error.message : connectError(target.name, (error as NodeJS.ErrnoException).code));
    }
    const socket = stream.socket; socket.setNoDelay(true);
    if (head.length) this.emit(owner, { type: 'data', streamId, data: new Uint8Array(head) });
    socket.on('data', (data: Buffer) => this.emit(owner, { type: 'data', streamId, data: new Uint8Array(data) }));
    socket.on('error', () => { /* Reported by close. */ });
    socket.on('close', (hadError) => {
      if (this.streams.get(streamId) !== stream) return; this.streams.delete(streamId);
      this.emit(owner, stream.closing ? { type: 'closed', streamId } : { type: 'closed', streamId, error: hadError ? `The connection to ${target.name}'s screen was lost.` : `${target.name} ended screen sharing.` });
    });
    stream.ready = true;
    return { kind, ...chosen };
  }

  send(owner: number, streamId: string, data: Uint8Array) {
    const stream = this.owned(owner, streamId); if (stream.ready && !stream.socket.destroyed) stream.socket.write(data);
    return null;
  }

  close(owner: number, streamId: string) {
    const stream = this.streams.get(streamId); if (!stream || stream.owner !== owner) return null;
    stream.closing = true; stream.abort.abort(); stream.socket.destroy();
    if (!stream.ready) { this.streams.delete(streamId); this.emit(owner, { type: 'closed', streamId }); }
    return null;
  }

  /** On quit, or when the window that opened them reloads. */
  closeAll(owner?: number) { for (const [streamId, stream] of [...this.streams]) if (owner === undefined || stream.owner === owner) { stream.closing = true; stream.abort.abort(); stream.socket.destroy(); this.streams.delete(streamId); } }

  credentials(id: string): ScreenCredentials | null {
    const saved = this.saved()[id]; if (!saved || !this.cipher.available()) return null;
    try { return { username: saved.username, password: this.cipher.decrypt(saved.password) }; } catch { return null; }
  }

  saveCredentials(id: string, credentials: ScreenCredentials) {
    if (!this.target(id)) throw new HubError('SCREEN_UNKNOWN', 'That computer is not linked.');
    if (!this.cipher.available()) throw new HubError('SCREEN_KEYCHAIN', 'This computer cannot encrypt saved passwords, so Trace will ask each time.');
    save(this.root, FILE, { ...this.saved(), [id]: { username: credentials.username, password: this.cipher.encrypt(credentials.password) } });
    return null;
  }

  forgetCredentials(id: string) {
    const { [id]: _gone, ...rest } = this.saved(); save(this.root, FILE, rest);
    return null;
  }

  private saved() { return load(this.root, FILE, savedSchema, {}); }
  private owned(owner: number, streamId: string): Stream {
    const stream = this.streams.get(streamId);
    if (!stream || stream.owner !== owner) throw new HubError('SCREEN_CLOSED', 'That screen connection has closed.');
    return stream;
  }
}
