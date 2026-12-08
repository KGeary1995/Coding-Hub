import http from 'node:http';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { load, save } from '../workbench/local-store';
import { RfbSession, type ScreenInput, type ScreenSource } from './rfb-server';
import { MAX_DISPLAYS } from '../../../shared/screen';

/** The screen service's switch, written by Trace's settings and read by the service, which quits when it turns off. */
export const SHARE_FILE = 'screen-share.json';
/** `elevated`: the service runs as administrator (a scheduled task starts it), so it can also control apps that do. */
const shareSchema = z.object({ enabled: z.boolean(), elevated: z.boolean().optional() }).strict();
export type ShareSetting = z.infer<typeof shareSchema>;
export function shareSetting(root: string): ShareSetting { try { return load(root, SHARE_FILE, shareSchema, { enabled: false }); } catch { return { enabled: false }; } }
/** Only what the service needs from Trace's paired devices; the remote owns that file and its full shape. */
const devicesSchema = z.array(z.object({ name: z.string(), tokenHash: z.string(), kind: z.enum(['phone', 'computer']).optional() }).passthrough()).max(20);
/**
 * Trace's own key to the service, for a phone it has let in (the phone opens its Screen through Trace's remote, with a
 * one-time ticket; the service never sees the phone's key). It lives in Trace's data folder, which only this user reads.
 */
export const LOCAL_FILE = 'screen-service-local.json';
const localSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export function localScreenToken(root: string): string | null { try { return load(root, LOCAL_FILE, localSchema.nullable(), null)?.token ?? null; } catch { return null; } }
/** Made by the service when it starts, if there is none yet; on Windows it is then (again) limited to this user (protectLocalToken). */
export function ensureLocalScreenToken(root: string) {
  let token = localScreenToken(root); if (!token) { token = randomBytes(32).toString('base64url'); save(root, LOCAL_FILE, { token }); }
  try { protectLocalToken(root); } catch { /* Left as the data folder has it; tried again at the next start. */ }
  return token;
}
type RunSync = (file: string, args: string[]) => string;
const runSync: RunSync = (file, args) => execFileSync(file, args, { windowsHide: true, encoding: 'utf8', timeout: 15000 });
/**
 * Windows: the key file (Trace's own key to its screen service, for phones it lets in) readable only by this user and
 * SYSTEM, its inherited access removed, so another account or an app container that can read Trace's data folder cannot
 * take it. A program running as this user still can (it could also run Trace). By full paths: whoami and icacls are
 * otherwise looked up in the current folder and on PATH first.
 */
export function protectLocalToken(root: string, run: RunSync = runSync, platform = process.platform) {
  if (platform !== 'win32') return;
  const system = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const sid = /"(S-1-[0-9-]+)"\s*$/.exec(run(path.win32.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']).trim())?.[1];
  if (!sid) throw new Error('This Windows user could not be named.');
  run(path.win32.join(system, 'icacls.exe'), [path.join(root, LOCAL_FILE), '/inheritance:r', '/grant:r', `*${sid}:F`, '*S-1-5-18:F']);
}
/** The name a phone is shown by, at the clock: printable, short. */
const viewerName = (value: string | string[] | undefined) => (typeof value === 'string' ? value.replace(/[^\p{L}\p{N} .'()_-]/gu, '').trim().slice(0, 80) : '') || 'A phone';
export function shareEnabled(root: string) { return shareSetting(root).enabled; }
export function shareElevated(root: string) { return shareSetting(root).elevated === true; }
/**
 * Let my other computers start Trace here (after 1.63.1): on unless turned off. Its own file, not screen-share.json, whose
 * strict schema an older service would read as sharing off.
 */
export const START_FILE = 'trace-start.json';
const startSchema = z.object({ enabled: z.boolean() }).strict();
export function startEnabled(root: string) { try { return load(root, START_FILE, startSchema, { enabled: true }).enabled; } catch { return true; } }
export function saveStartEnabled(root: string, enabled: boolean) { save(root, START_FILE, { enabled }); }
/** Whether a computer is linked to this one (holds a key to it): without one, nobody could ask the service for anything. */
export function linkedHere(root: string) { try { return load(root, 'remote-devices.json', devicesSchema, []).some((item) => item.kind === 'computer'); } catch { return false; } }
/** The service runs for either switch: sharing the screen (Windows), or starting Trace for a linked computer. */
export function serviceWanted(root: string) { return shareEnabled(root) || startEnabled(root) && linkedHere(root); }
/** How long a capture may take to start before the viewer is told; it waits longer (ANSWER_TIMEOUT in screen-sharing.ts). */
export const OPEN_TIMEOUT = 20000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** `displays`: how many this computer has; `display`: the one shown, 1 and up from the left, or 0 for all. */
export interface ScreenCaptureSession { source: ScreenSource; input: ScreenInput & { close(): void }; stop(): void; displays?: number; display?: number }
/** What the service needs from Electron: the capture and the input for one viewer, the clipboard, and a way to show who watches. */
export interface ScreenServiceHost {
  /** `display`: what the viewer asked to see, 0 for every display. None on a Mac, which shares its screen through macOS Screen Sharing. */
  open?(display: number): Promise<ScreenCaptureSession>;
  readClipboard?(): Promise<string>;
  /** Someone started (a name, with a way to disconnect them) or stopped (null) watching. */
  viewing(name: string | null, disconnect: () => void): void;
  /**
   * Starts Trace here in the tray (it shows nothing if it already runs), for a linked computer that found it closed
   * (`from`: its name); settles once Trace was started or found running, and fails if it could not be started.
   */
  openTrace?(from: string): void | Promise<void>;
}
/** One start of Trace for linked computers at most this often: asking again while it opens does nothing more. */
export const OPEN_TRACE_MS = 20000;

/**
 * The Windows screen service's server: it listens on this computer only, and `tailscale serve` passes it
 * https://<name>.ts.net/api/screen (without the path). A linked computer upgrades that request to a VNC stream, signed
 * in with the key it was linked with (the remote's own paired computers, read fresh each time, so removing one there
 * locks it out here too). Phones' keys are refused. One viewer at a time: a new one replaces the last.
 */
export class ScreenService {
  private server: http.Server | null = null;
  /** `keyHash`: the linked computer's key (null for a phone Trace let in), looked up again by `recheck`. */
  private viewer: { name: string; keyHash: string | null; socket: Duplex; session: RfbSession | null; capture: ScreenCaptureSession | null } | null = null;
  /** The Trace version this service runs, told in /health so Trace can replace a service an update left behind (ScreenShare.start). */
  version: string | null = null;
  /** Someone is viewing, or connecting. */
  get busy() { return this.viewer !== null; }
  constructor(private root: string, private name: () => string, private host: ScreenServiceHost, private openTimeout = OPEN_TIMEOUT) {}

  async listen(port: number) {
    const server = http.createServer((request, response) => {
      if (request.method === 'POST' && request.url?.endsWith('/check')) { void this.check(request, response); return; }
      if (request.method === 'POST' && request.url?.endsWith('/open-trace')) { void this.openTrace(request, response); return; }
      const ok = request.method === 'GET' && (request.url === '/health' || request.url?.endsWith('/health'));
      response.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(ok ? { ok: true, ...(this.version ? { version: this.version } : {}) } : { error: 'Not found.' }));
    });
    server.on('upgrade', (request, socket, head) => void this.upgrade(request, socket, head).catch(() => socket.destroy()));
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    // Trace's own key, for phones it lets in, is made here once if there is none yet.
    try { ensureLocalScreenToken(this.root); } catch { /* Then only linked computers get in. */ }
    this.server = server; return (server.address() as AddressInfo).port;
  }
  private checking: Promise<string | null> | null = null;
  /**
   * Trace asking, with its own key, whether the screen can be captured at all: a capture is started as for a viewer and
   * stopped at once, with nobody shown as watching. /health only says the service runs; one that ran but could capture
   * nothing refused every viewer for days unnoticed (2026-11-22). While someone watches, the capture plainly works.
   */
  private async check(request: http.IncomingMessage, response: http.ServerResponse) {
    const answer = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); };
    request.resume();
    const header = request.headers.authorization; const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : ''; const local = localScreenToken(this.root);
    if (request.headers['tailscale-funnel-request'] !== undefined || !local || !/^[A-Za-z0-9_-]{43}$/.test(token) || !same(token, local)) return answer(401, { error: 'Only Trace on this computer checks its screen service.' });
    const open = this.host.open; if (!open) return answer(404, { error: 'Not found.' });
    if (this.viewer) return answer(200, { ok: true });
    this.checking ??= (async () => {
      const opening = open(0); let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('the capture did not start in time')), this.openTimeout); });
      // Whenever it starts, it is closed again: nobody is watching.
      void opening.then((capture) => { capture.input.close(); capture.stop(); }, () => {});
      try { await Promise.race([opening, late]); return null; } catch (error) { return (error as Error).message || 'the screen could not be captured'; } finally { clearTimeout(timer); }
    })().finally(() => { this.checking = null; });
    const problem = await this.checking; answer(200, problem ? { ok: false, error: problem } : { ok: true });
  }
  private openedAt = 0;
  /**
   * A linked computer that cannot reach Trace here (it was quit, or this computer restarted without Trace opening) asks
   * the service, which runs from sign-in, to start it: with its link key, as for the screen, and only while Let my other
   * computers start Trace here is on (before, only while sharing was on, so a Mac could not be started at all). Phones'
   * keys and Tailscale Funnel are refused. Trace starts in the tray, so nothing appears on this screen.
   */
  private async openTrace(request: http.IncomingMessage, response: http.ServerResponse) {
    const answer = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); };
    request.resume();
    if (request.headers['tailscale-funnel-request'] !== undefined) return answer(403, { error: 'Trace cannot be opened through Tailscale Funnel.' });
    const header = request.headers.authorization; const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    let devices: z.infer<typeof devicesSchema> = []; try { devices = load(this.root, 'remote-devices.json', devicesSchema, []); } catch { /* Unreadable: nobody may. */ }
    const device = /^[A-Za-z0-9_-]{43}$/.test(token) ? devices.find((item) => same(item.tokenHash, hash(token))) : undefined;
    if (!device) return answer(401, { error: `${this.name()} no longer accepts this computer. Link it again in Settings → Other computers.` });
    if (device.kind !== 'computer') return answer(403, { error: 'Only a linked computer can open Trace here.' });
    if (!startEnabled(this.root)) return answer(403, { error: `Let my other computers start Trace here is off on ${this.name()} (Settings → Other computers there), so Trace can't be started from here.` });
    if (!this.host.openTrace) return answer(404, { error: 'Not found.' });
    // Waited on, so a start that failed says so (500) and does not hold the next one back for OPEN_TRACE_MS.
    const now = Date.now(); if (now - this.openedAt >= OPEN_TRACE_MS) { this.openedAt = now; try { await this.host.openTrace(device.name); } catch { this.openedAt = 0; return answer(500, { error: `Trace could not be started on ${this.name()}.` }); } }
    return answer(200, { ok: true });
  }
  async close() { this.disconnect(); const server = this.server; this.server = null; if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }); }
  get watching() { return this.viewer?.name ?? null; }

  disconnect() {
    const viewer = this.viewer; if (!viewer) return; this.viewer = null;
    viewer.session?.close(); viewer.socket.destroy(); viewer.capture?.input.close(); viewer.capture?.stop();
    this.host.viewing(null, () => {});
  }

  /** Called every few seconds: a linked computer removed from the list since it connected loses its session (the key is checked at the upgrade only). */
  recheck() {
    const hash = this.viewer?.keyHash; if (!hash) return;
    let devices: z.infer<typeof devicesSchema> = []; try { devices = load(this.root, 'remote-devices.json', devicesSchema, []); } catch { /* Unreadable: nobody stays. */ }
    if (!devices.some((item) => item.kind === 'computer' && same(item.tokenHash, hash))) this.disconnect();
  }

  private refuse(socket: Duplex, status: number, error: string) {
    const body = JSON.stringify({ error });
    socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  private async upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => {});
    // Tailscale Funnel would put this on the public internet; refuse rather than rely on the key alone.
    if (request.headers['tailscale-funnel-request'] !== undefined) return this.refuse(socket, 403, 'Screen sharing is not available through Tailscale Funnel.');
    if (request.headers.upgrade?.toLowerCase() !== 'trace-screen') return this.refuse(socket, 400, 'Not a screen connection.');
    // No screen here (a Mac's service only starts Trace): not a refusal, so the viewer tries macOS Screen Sharing instead.
    const open = this.host.open; if (!open) return this.refuse(socket, 404, 'Not found.');
    const header = request.headers.authorization; const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    let devices: z.infer<typeof devicesSchema> = []; try { devices = load(this.root, 'remote-devices.json', devicesSchema, []); } catch { /* Unreadable: nobody is let in. */ }
    // Trace's own key: a phone Trace's remote let in with a ticket, named in X-Trace-Viewer. Phones' own keys stay refused.
    const local = localScreenToken(this.root); const viaTrace = local !== null && /^[A-Za-z0-9_-]{43}$/.test(token) && same(token, local);
    const device = viaTrace ? undefined : /^[A-Za-z0-9_-]{43}$/.test(token) ? devices.find((item) => same(item.tokenHash, hash(token))) : undefined;
    if (!viaTrace && !device) return this.refuse(socket, 401, `${this.name()} no longer accepts this computer. Link it again in Settings → Other computers.`);
    if (device && device.kind !== 'computer') return this.refuse(socket, 403, 'A phone opens this screen through Trace’s phone access (Screen in the phone app), not with its own key.');
    const name = viaTrace ? viewerName(request.headers['x-trace-viewer']) : device!.name;
    if (!shareEnabled(this.root)) return this.refuse(socket, 403, `Screen sharing is off on ${this.name()}. There, in Trace, turn on Settings → Other computers → Share this screen.`);
    this.disconnect();
    const viewer: NonNullable<ScreenService['viewer']> = { name, keyHash: device ? device.tokenHash : null, socket, session: null, capture: null }; this.viewer = viewer;
    const left = () => { if (this.viewer === viewer) this.disconnect(); }; socket.on('close', left); socket.on('end', left);
    // A capture that never starts (the hidden capture window hung, say) must not leave the viewer waiting with no reason.
    // ?display=N: one display (1 and up, from the left) rather than all of them side by side.
    const asked = Number(new URL(request.url ?? '/', 'http://localhost').searchParams.get('display') ?? 0); const display = Number.isInteger(asked) && asked >= 0 && asked <= MAX_DISPLAYS ? asked : 0;
    const opening = open(display); let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('it did not start in time. Try Reconnect; if it keeps happening, turn Share this screen off and on again there')), this.openTimeout); });
    try { viewer.capture = await Promise.race([opening, late]); }
    catch (error) {
      // Should it start after all, nobody is waiting for it.
      void opening.then((capture) => { if (this.viewer?.capture !== capture) { capture.input.close(); capture.stop(); } }, () => {});
      if (this.viewer === viewer) this.viewer = null;
      return this.refuse(socket, 503, `${this.name()} could not capture its screen: ${(error as Error).message}`);
    } finally { clearTimeout(timer); }
    if (this.viewer !== viewer || socket.destroyed) { viewer.capture.input.close(); viewer.capture.stop(); return; }
    // Which display it shows, and how many there are, so the viewer can offer the others.
    const { displays, display: shown } = viewer.capture;
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: trace-screen\r\nConnection: Upgrade\r\n${displays !== undefined ? `X-Trace-Displays: ${displays}\r\nX-Trace-Display: ${shown ?? 0}\r\n` : ''}\r\n`);
    if (head.length) socket.unshift(head);
    viewer.session = new RfbSession(socket, viewer.capture.source, viewer.capture.input, this.name(), () => { if (this.viewer === viewer) this.disconnect(); }, this.host.readClipboard);
    this.host.viewing(name, () => { if (this.viewer === viewer) this.disconnect(); });
  }
}
