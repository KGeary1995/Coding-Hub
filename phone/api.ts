import type { UndoAnswer, UndoRequest } from '../shared/undo';
import type { RemoteTableOpen, RemoteTables } from '../shared/remote-tables';
import type { RemoteAssistants } from '../shared/connector';
import type { ChannelControl, ChatReplay, RemoteChannel, RemoteChannelChange, RemoteChannelSettings, RemoteCopy, RemoteMe, RemoteProject, RemoteStart, RemoteStartModels } from '../shared/remote';
import type { ChatEnvelope, ChatRequest } from '../shared/chat';
import type { ChannelEngine } from '../shared/types';

/** The phone's device key, given once when it paired. */
const KEY = 'trace-remote-token';
export const token = { get: () => localStorage.getItem(KEY), set: (value: string) => localStorage.setItem(KEY, value), clear: () => localStorage.removeItem(KEY) };

/** `home` is false when another computer, reached directly, no longer accepts this phone; only its key is dropped. */
export class Unpaired extends Error { constructor(readonly home = true) { super('This phone is not paired. Pair it again from Settings on the computer.'); } }

/**
 * Another of the person's computers this phone can reach directly, with a phone key the computer that served this app
 * fetched for it. Used when that computer is off, so one app on the phone works with whichever computer is on.
 */
export interface Sibling { id: string; name: string; url: string; token: string }
const SIBLINGS = 'trace-remote-computers'; const HOME_NAME = 'trace-remote-home-name';
export const siblings = {
  list: (): Sibling[] => { try { const value = JSON.parse(localStorage.getItem(SIBLINGS) ?? '[]') as Sibling[]; return Array.isArray(value) ? value : []; } catch { return []; } },
  save: (list: Sibling[]) => localStorage.setItem(SIBLINGS, JSON.stringify(list)),
  remove: (id: string) => siblings.save(siblings.list().filter((item) => item.id !== id)),
};
export const homeName = () => localStorage.getItem(HOME_NAME);

/**
 * The computer this phone last connected to ('' for the one that served this app), asked first the next time. Before,
 * every open, and every channel opened, waited six seconds for this app's own computer even when it had been off for days.
 */
const LAST = 'trace-remote-last';
/** Where requests go: the computer that served this app (`id` null), or another one directly. */
export interface Target { id: string | null; name: string | null; base: string; key: () => string | null }
const home: Target = { id: null, name: null, base: '', key: () => token.get() };
const direct = (sibling: Sibling): Target => ({ id: sibling.id, name: sibling.name, base: sibling.url.replace(/\/$/, ''), key: () => sibling.token });
let active: Target = home;
/** Every computer this phone can reach, the one it last connected to first, then the one that served this app. */
function computers(): Target[] {
  const all = [home, ...siblings.list().map(direct)]; const last = localStorage.getItem(LAST) || null;
  return [...all.filter((target) => target.id === last), ...all.filter((target) => target.id !== last)];
}
/** The computer the phone is talking to now. */
export const activeTarget = () => active;

export async function api(path: string, init: RequestInit = {}, target: Target = active) {
  const response = await fetch(target.base + path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${target.key() ?? ''}`, 'Content-Type': 'application/json' } });
  if (response.status === 401) { if (target.id) { siblings.remove(target.id); throw new Unpaired(false); } token.clear(); throw new Unpaired(); }
  if (!response.ok) { const said = await response.json().catch(() => ({})) as { error?: string; code?: string }; throw Object.assign(new Error(said.error ?? 'The computer did not accept the request.'), { status: response.status, code: said.code }); }
  return response;
}

/**
 * Why this app's computer could not be connected to, naming it and its address: the installed app belongs to the
 * computer it was added from and opens from its saved copy while that one is off, so "reconnecting…" alone left a
 * phone waiting on a computer the person did not know it was asking for (2026-11-14).
 */
export function connectionProblem(error: unknown, name: string | null, host: string): string {
  const computer = name ? `${name} (${host})` : host; const status = (error as { status?: number }).status;
  // Tailscale answers 502 for a computer that is on while Trace is closed or still starting.
  if (status && status >= 500) return `${computer} is on, but Trace is not open there. Open Trace on that computer, or add this app again from the computer you want.`;
  if (status) return `${computer} did not accept this phone: ${(error as Error).message}`;
  return `${computer} can’t be reached. It may be asleep or off. Check that it is awake, and that Tailscale is connected on this phone.`;
}

export async function pair(code: string, name: string) {
  const response = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name }) });
  const body = await response.json().catch(() => ({})) as { token?: string; error?: string };
  if (!response.ok || !body.token) throw new Error(body.error ?? 'Pairing failed.');
  token.set(body.token);
}

/** The most the computer takes in one piece of input. */
export const INPUT_LIMIT = 4096;
/** Input the computer has not taken in this long fails, rather than holding every key typed after it on a weak connection. */
export const INPUT_TIMEOUT = 8000;
let queue: Promise<unknown> = Promise.resolve(); let failures = 0;
/**
 * Input goes out one request at a time, in the order it was typed, so "y" then Enter can never arrive reversed. When
 * one fails, the keys already waiting behind it are not sent: arriving late, they would answer whatever the CLI shows by then.
 */
/** `attention`: Allow or Deny names the request it answers, so the computer refuses it once that was answered (ANSWERED). */
export function send(sessionId: string, runId: string, data: string, attention?: string) {
  const body = JSON.stringify({ sessionId, runId, data, ...(attention ? { attention } : {}) }); const after = failures;
  const delivery = queue.then(async () => {
    if (after !== failures) throw new Error('Not sent, because what was typed before it did not get through. Check the channel, then type it again.');
    try { return await api('/api/input', { method: 'POST', body, signal: AbortSignal.timeout(INPUT_TIMEOUT) }); }
    catch (error) {
      failures++;
      if ((error as Error).name === 'TimeoutError') throw new Error(`The computer did not answer within ${INPUT_TIMEOUT / 1000} seconds. Check the channel before typing again: that may not have arrived.`);
      throw error;
    }
  });
  queue = delivery.catch(() => {});
  return delivery;
}
/** Asks the computer to draw a channel at this phone's size (it gives it back to the desktop when asked or when the phone leaves). */
/** Resolves true when the channel is now drawn at the phone's size; false when the computer only recorded it (asked without `force`). */
export const sizeChannel = async (sessionId: string, runId: string, cols: number, rows: number, force = false) => {
  const response = await api('/api/size', { method: 'POST', body: JSON.stringify({ sessionId, runId, cols, rows, ...(force ? { force } : {}) }) });
  // Computers from before this change apply every request.
  return (await response.json().catch(() => ({})) as { held?: boolean }).held !== false;
};
/** `keepalive`: sent as the phone is locked or the app put away, when a browser drops an ordinary request and the computer would keep the phone's size. */
export const releaseChannel = (sessionId: string) => api('/api/size', { method: 'DELETE', body: JSON.stringify({ sessionId }), keepalive: true });

/** The phone shows a channel marked Done: its Done clears on the computer and every other screen. A computer before seen state answers 404. */
export const seeChannel = (sessionId: string) => api('/api/seen', { method: 'POST', body: JSON.stringify({ sessionId }) });

/** Removes this phone from its computer and from every other computer it could reach directly. */
export const unpair = async () => {
  await Promise.all(siblings.list().map((sibling) => api('/api/unpair', { method: 'POST' }, direct(sibling)).catch(() => {})));
  siblings.save([]); await api('/api/unpair', { method: 'POST' }, home).finally(() => token.clear());
};

/**
 * Asks the computer that served this app for keys to the other computers linked to it, so the phone can still reach
 * them if this one is off. Only computers it has no key for yet are asked for.
 */
export async function collectKeys() {
  if (active !== home) return;
  const info = await (await api('/api/computers', {}, home)).json() as { self: { id: string; name: string } | null; others: { id: string; name: string }[] };
  if (info.self) localStorage.setItem(HOME_NAME, info.self.name);
  const known = new Set(siblings.list().map((item) => item.id));
  for (const other of info.others) if (!known.has(other.id)) {
    try { const sibling = await (await api('/api/computer-key', { method: 'POST', body: JSON.stringify({ id: other.id }) }, home)).json() as Sibling; if (sibling.token && sibling.url) siblings.save([...siblings.list().filter((item) => item.id !== sibling.id), sibling]); }
    catch { /* Asked again on the next connection. */ }
  }
}

/** Whether this browser can receive alerts here; on iPhone and iPad that needs Trace added to the Home Screen first. */
export function alertsSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
// Alerts come from the computer that served this app: a browser takes push messages from one computer's key here.
/** Whether this phone gets them, and whether finished replies are among them (`replies` absent: that computer's Trace cannot tell of them). */
export async function alertsNow() { return (await (await api('/api/alerts', {}, home)).json()) as { on: boolean; replies?: boolean }; }
/** Whether this phone is also told when an agent finishes; what the computer kept. */
export async function alertReplies(on: boolean) { return ((await (await api('/api/alert-replies', { method: 'POST', body: JSON.stringify({ on }) }, home)).json()) as { replies: boolean }).replies; }
/** Asks for permission, subscribes with the computer's key and hands the subscription to the computer. */
export async function enableAlerts() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Alerts are blocked for Trace in this browser’s settings.');
  const { publicKey } = await (await api('/api/alerts', {}, home)).json() as { publicKey: string };
  const registration = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  const existing = await registration.pushManager.getSubscription();
  // A subscription made for another computer's key cannot carry this one's alerts.
  if (existing && existing.options.applicationServerKey && new Uint8Array(existing.options.applicationServerKey).join() !== key.join()) await existing.unsubscribe();
  const subscription = (await registration.pushManager.getSubscription()) ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/api/alerts', { method: 'POST', body: JSON.stringify(subscription.toJSON()) }, home);
}
export async function disableAlerts() {
  await api('/api/alerts', { method: 'DELETE' }, home);
  await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe();
}

export type StreamEvent =
  | { type: 'channels'; data: RemoteChannel[] }
  | { type: 'output'; data: { sessionId: string; runId: string; data: string } }
  /** The channel's screen as it is now, at the size it is drawn at. */
  | { type: 'replay'; data: { sessionId: string; runId: string; data: string; cols: number; rows: number } }
  | { type: 'resize'; data: { sessionId: string; runId: string; cols: number; rows: number } }
  /** A chat channel's message, reply, approval or Round Table change (for the chat this phone follows). */
  | { type: 'chat'; data: ChatEnvelope }
  /** A chat channel's recent events, sent once as the phone starts following it. */
  | { type: 'chat-replay'; data: ChatReplay }
  /** This phone's own permissions changed on the computer. */
  | { type: 'me'; data: RemoteMe }
  /** A bot's chat on the computer's Bots page started, stopped or changed what it is doing: read `/api/bot-chats` again (docs/bots.md, section 22). */
  | { type: 'bot-chats'; data: Record<string, never> }
  /** What assistants in the cloud ask the person, and whether they can reach Trace; sent only to a phone that may start and stop agents. */
  | { type: 'assistants'; data: { assistants: RemoteAssistants | null } }
  /** The Trace version of the computer the stream is from, sent as it opens (from 1.27). */
  | { type: 'version'; data: string };

/** Who this phone is to the computer, and whether it may start and stop agents. */
export const whoAmI = async (target: Target = active) => await (await api('/api/me', {}, target)).json() as RemoteMe;
/**
 * What this phone may do (start, stop, + Channel) and on which computer, asked of `target` each time a stream connects
 * there: it may have changed while the phone was away, and a computer reached directly answers for itself. null when
 * the phone has moved on to another computer meanwhile, whose own answer counts instead.
 */
export async function meOn(target: Target): Promise<RemoteMe | null> { const found = await whoAmI(target); return active === target ? found : null; }
/** A chat request (a message, an approval, a stop, a Round Table change) for a chat channel. */
export const chat = async (request: ChatRequest) => { const answer = await api('/api/chat', { method: 'POST', body: JSON.stringify(request) }); return request.action === 'attach' ? await answer.json() as { path?: string } : undefined; };
/** Start, stop, restart or close a channel on this computer (the phone needs Can start and stop agents). */
export const control = async (sessionId: string, value: ChannelControl) => { await api('/api/control', { method: 'POST', body: JSON.stringify({ sessionId, control: value }) }); };
/** A channel's name, permissions, model and effort on this computer, and changing them (the phone needs Can start and stop agents). */
export const channelSettings = async (sessionId: string) => await (await api(`/api/channel-settings?sessionId=${encodeURIComponent(sessionId)}`)).json() as RemoteChannelSettings;
export const changeChannel = async (change: RemoteChannelChange) => await (await api('/api/channel-settings', { method: 'POST', body: JSON.stringify(change) })).json() as RemoteChannelSettings;
/** Adds a channel on this computer: a terminal channel, or Claude chat / Codex chat with `chat`. */
export const addChannel = async (engine: ChannelEngine, chatChannel = false, like?: string, agent?: string, directory?: string, target: Target = active) => { await api('/api/channel-add', { method: 'POST', body: JSON.stringify({ engine, ...(chatChannel ? { chat: true } : {}), ...(like ? { like } : {}), ...(agent ? { agent } : {}), ...(directory ? { directory } : {}) }) }, target); };
/** Undo last turn of a channel, as its tile does it (shared/undo.ts). A refusal's `code` is UNDO_STALE when the files changed after the question. */
export const undoTurn = async <T extends UndoAnswer>(request: UndoRequest) => await (await api('/api/undo', { method: 'POST', body: JSON.stringify(request) })).json() as T;
/** The Round Tables of the computer a chat runs on, and one opened there as chosen (shared/remote-tables.ts). */
export const roundTables = async (sessionId: string) => await (await api(`/api/tables?sessionId=${encodeURIComponent(sessionId)}`)).json() as RemoteTables;
export const openRoundTable = async (open: RemoteTableOpen) => { await api('/api/table-open', { method: 'POST', body: JSON.stringify(open) }); };
/** Opens or closes a side question on a chat; its messages then go by the side chat's own id (RemoteSide). */
export const aside = async (sessionId: string, open: boolean) => { await api('/api/aside', { method: 'POST', body: JSON.stringify({ sessionId, open }) }); };
/** The models a new chat for an agent can start with there. A Trace before 1.127.0 has no such list. */
export const startModels = async (work: Pick<RemoteStart, 'engine' | 'agent' | 'directory'>, target: Target = active, signal?: AbortSignal) => await (await api(`/api/start-models?${new URLSearchParams(work as Record<string, string>)}`, { signal }, target)).json() as RemoteStartModels;
/** Starts work in one step: a new channel for the agent in the project, given the request. */
export const startWork = async ({ sessionId, ...work }: RemoteStart, target: Target = active) => { await api('/api/channel-start', { method: 'POST', body: JSON.stringify({ id: sessionId, ...work }) }, target); };
/**
 * A copy of a project for a new channel, made on the computer; without `directory`, of its open project. It can take
 * minutes, so the computer answers 202 while it works and is asked again with the same id, which never makes a second
 * one. A phone locked meanwhile loses its connection: it asks a few times more before saying so. Always the same `target`,
 * though the phone may go over to another computer meanwhile: the channel is then started there too.
 */
export async function makeCopy(id: string, directory?: string, target: Target = active, pause = 2000): Promise<RemoteCopy> {
  for (let lost = 0; ;) {
    try { const answer = await api('/api/worktree', { method: 'POST', body: JSON.stringify({ id, ...(directory ? { directory } : {}) }) }, target); if (answer.status !== 202) return await answer.json() as RemoteCopy; lost = 0; }
    catch (error) { if (error instanceof Unpaired || (error as { status?: number }).status || ++lost > 5) throw error; }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}
/** The projects the computer lists for a new channel (full folders), or with `sessionId` those of the computer that channel runs on; none from a Trace that has no such list (it answers 404), where a channel opens as it always did. */
export const projects = async (sessionId?: string, target: Target = active): Promise<RemoteProject[]> => { try { return await askProjects(sessionId, target); } catch { return []; } };
/** The same, throwing when the computer gave no list; none from a Trace too old to have one (404). */
export async function askProjects(sessionId?: string, target: Target = active, signal?: AbortSignal): Promise<RemoteProject[]> {
  try { const body = await (await api(sessionId ? `/api/projects?sessionId=${encodeURIComponent(sessionId)}` : '/api/projects', { signal }, target)).json() as { projects?: RemoteProject[] }; return Array.isArray(body.projects) ? body.projects.filter((item) => typeof item?.directory === 'string' && typeof item.name === 'string') : []; } catch (error) { if ((error as { status?: number }).status === 404) return []; throw error; }
}

/** An open event stream: when it last heard from its computer, which one that is, and how to replace it. */
interface OpenStream { heard: number; restart: () => void; target: Target }
const streams = new Set<OpenStream>();
/** The computer pings every 25 seconds: a stream silent for longer than this missed one. */
export const STREAM_QUIET = 30000;
/**
 * Replaces each stream that has heard nothing for `quiet` ms. Called when the page comes back to the front or the
 * network returns: a phone's browser can keep a connection that died while it was locked without reporting an error,
 * and the minute-long silence check does not run while it sleeps, so the old screen would show as live meanwhile.
 */
export function revive(quiet = STREAM_QUIET) { const now = Date.now(); for (const stream of [...streams]) if (now - stream.heard > quiet) stream.restart(); }

/** How long a computer is asked alone before the next one is asked as well: one that is off leaves a request unanswered. */
export const HEAD_START = 1500;
interface Opened { target: Target; response: Response; controller: AbortController }
/**
 * Opens `path` on the first of `targets` to answer, or null when none does within six seconds each. They are asked in
 * order, each with a head start on the next (none after one that fails at once); the others are dropped once one answers.
 */
function firstAnswer(targets: Target[], path: string, signal: AbortSignal, onError: (target: Target, error: unknown) => void): Promise<Opened | null> {
  return new Promise((resolve) => {
    const tries = new Set<AbortController>(); let next = 0; let head: ReturnType<typeof setTimeout> | undefined; let done = false;
    const finish = (value: Opened | null) => {
      if (done) return; done = true; clearTimeout(head); signal.removeEventListener('abort', give);
      for (const controller of tries) if (controller !== value?.controller) controller.abort();
      resolve(value);
    };
    const give = () => finish(null); signal.addEventListener('abort', give);
    const ask = () => {
      clearTimeout(head); const target = targets[next++]; if (!target) { if (!tries.size) finish(null); return; }
      const controller = new AbortController(); tries.add(controller); const limit = setTimeout(() => controller.abort(), 6000);
      void api(path, { signal: controller.signal }, target).finally(() => clearTimeout(limit)).then((response) => finish({ target, response, controller }), (error) => {
        tries.delete(controller); if (done) return;
        // Told of an error, the caller may have stopped it all (this phone was removed there): no other computer is asked then.
        onError(target, error); if (!signal.aborted) ask();
      });
      if (next < targets.length) head = setTimeout(ask, HEAD_START);
    };
    ask();
  });
}

/**
 * Follows a computer's event stream (server-sent events read through fetch, which can send the device key): the one
 * the phone last connected to, or whichever of its computers answers first after that (firstAnswer). It reconnects
 * after a drop until `stop` is called, and while on another computer than the one that served this app it checks every
 * 30 seconds whether that one is back, and moves there. `onState` reports the connection and which computer,
 * and, when no computer could be connected to, why this app's own could not (`problem`).
 *
 * `leads`: the one stream that chooses the computer every request goes to (the list's, or the channel's own). Any other
 * (one per further seat of a Round Table) passes false: it connects only where the leading one is, and is replaced when
 * that moves. Before, each failed over by itself, and one seat's slow connection sent every request to another computer.
 */
export function follow(sessionId: string | null, onEvent: (event: StreamEvent) => void, onState: (connected: boolean, via: Target, problem?: string) => void, onUnpaired: () => void, leads = true) {
  let stopped = false; let controller: AbortController | null = null; let revived = false;
  const run = async () => {
    while (!stopped) {
      let problem: string | undefined; let removed = false; let targets = leads ? computers() : [active];
      while (targets.length) {
        controller = new AbortController(); let back: ReturnType<typeof setInterval> | null = null; let stream: OpenStream | null = null;
        const opened = await firstAnswer(targets, '/api/stream' + (sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''), controller.signal, (target, error) => {
          if (error instanceof Unpaired && error.home) { removed = true; controller?.abort(); return; }
          // Only a connection that never opened is explained: one that dropped is usually back in two seconds.
          if (target === home) problem = connectionProblem(error, homeName(), location.host);
        });
        if (removed && !stopped) { stopped = true; onUnpaired(); }
        if (stopped) { opened?.controller.abort(); return; }
        if (!opened) break;
        const { target, response } = opened; const current = controller = opened.controller;
        try {
          // The phone moved to this computer: streams still open on the one it left start again here, at once.
          if (leads) { active = target; localStorage.setItem(LAST, target.id ?? ''); for (const other of [...streams]) if (other.target.id !== target.id) other.restart(); }
          onState(true, target);
          stream = { heard: Date.now(), restart: () => { revived = true; current.abort(); }, target }; streams.add(stream);
          if (leads && target !== home) back = setInterval(() => {
            void api('/api/computers', { signal: AbortSignal.timeout(4000) }, home).then(() => { localStorage.setItem(LAST, ''); revived = true; current.abort(); }, (error) => {
              // Removed on this app's own computer, which is no longer always the first one asked.
              if (error instanceof Unpaired && !stopped) { stopped = true; current.abort(); onUnpaired(); }
            });
          }, 30000);
          const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = '';
          // The computer sends a heartbeat every 25 seconds: a connection silent for a minute has stalled (the network
          // dropped it without saying so), and is replaced rather than left showing "live".
          let silence: ReturnType<typeof setTimeout> | null = null;
          const listen = () => { if (silence) clearTimeout(silence); silence = setTimeout(() => current.abort(), 60000); };
          for (;;) {
            listen(); let next: ReadableStreamReadResult<Uint8Array>;
            try { next = await reader.read(); } finally { if (silence) clearTimeout(silence); }
            const { value, done } = next; if (done) break;
            stream.heard = Date.now(); buffer += decoder.decode(value, { stream: true });
            let end; while ((end = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
              // Split on newlines only: a regular expression's line ends also include U+2028/U+2029, which JSON leaves unescaped in a CLI's output.
              const lines = block.split(/\r?\n/); const type = lines.find((line) => line.startsWith('event: '))?.slice(7); const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
              // One event the page cannot handle is skipped: dropping the stream would replay it on every reconnect.
              if (type && data) try { onEvent({ type, data: JSON.parse(data) } as StreamEvent); } catch { /* Skipped. */ }
            }
          }
          break;
        } catch {
          // Replaced after the phone woke, or another computer's stream ended: start again from the first one, not the next.
          if (revived || target !== home) break;
          targets = targets.filter((item) => item !== home);
        } finally { if (back) clearInterval(back); if (stream) streams.delete(stream); }
      }
      if (stopped) return;
      onState(false, active, problem); const wait = revived ? 0 : 2000; revived = false; await new Promise((resolve) => setTimeout(resolve, wait));
    }
  };
  void run();
  return () => { stopped = true; controller?.abort(); };
}
