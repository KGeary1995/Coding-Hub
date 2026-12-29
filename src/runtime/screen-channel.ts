import type { ScreenCredentials, ScreenEvent, ScreenKind, ScreenOpened, ScreenRequest } from '../../shared/screen';

export async function screen<T = null>(request: ScreenRequest): Promise<T> {
  if (!window.codingHub) throw new Error('This feature requires the desktop app.');
  const result = await window.codingHub.screen(request); if (!result.ok) throw new Error(result.error.message);
  return result.value as T;
}
export const savedCredentials = (id: string) => screen<ScreenCredentials | null>({ action: 'screen-credentials', id });

const channels = new Map<string, ScreenChannel>();
/** The host whose events are routed here (one per page; tests swap it). */
let listening: unknown = null;
function route(event: ScreenEvent) {
  const channel = channels.get(event.streamId); if (!channel) return;
  if (event.type === 'data') channel.receive(event.data); else channel.ended(event.error);
}

/**
 * A linked computer's screen-sharing connection, carried by the host, in the shape noVNC drives a WebSocket through
 * (its "raw channel": send, close, readyState, binaryType, protocol and the on* handlers).
 */
export class ScreenChannel {
  binaryType = 'arraybuffer'; protocol = '';
  readyState: 'connecting' | 'open' | 'closing' | 'closed' = 'connecting';
  onopen: ((event: Event) => void) | null = null; onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null; onerror: ((event: Event) => void) | null = null;
  /** Why the connection ended, when the window did not close it. */
  error: string | null = null;
  /** Which screen server answered, once open: Trace's (Windows) or the system's (macOS Screen Sharing). */
  kind: ScreenKind | null = null;
  /** From a Trace screen service: how many displays that computer has, and which it shows (0: all); undefined from others. */
  displays: number | undefined = undefined; display = 0;
  private readonly streamId = crypto.randomUUID();
  /** The server speaks first, as soon as the host connects, which can be before the host's answer to open arrives. */
  private early: Uint8Array[] = [];

  /** `display`: 0 for every display, or one of them (1 and up, from the left), on a Trace screen service. */
  constructor(computerId: string, display = 0) {
    if (window.codingHub && listening !== window.codingHub) { window.codingHub.onScreenEvent(route); listening = window.codingHub; }
    channels.set(this.streamId, this);
    screen<ScreenOpened>({ action: 'screen-open', id: computerId, streamId: this.streamId, ...(display ? { display } : {}) }).then((opened) => {
      if (this.readyState === 'closing') { void screen({ action: 'screen-close', streamId: this.streamId }).catch(() => {}); return; }
      if (this.readyState !== 'connecting') return;
      this.kind = opened?.kind ?? null; this.displays = opened?.displays; this.display = opened?.display ?? 0; this.readyState = 'open'; this.onopen?.(new Event('open'));
      for (const data of this.early) this.deliver(data); this.early = [];
    }, (error: Error) => this.ended(error.message));
  }

  send(data: ArrayBuffer | Uint8Array) {
    if (this.readyState !== 'open') return;
    // noVNC reuses its send buffer once this returns, so the bytes are copied now. Requests reach the host in order.
    const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0));
    void screen({ action: 'screen-send', streamId: this.streamId, data: bytes }).catch(() => {});
  }

  close() {
    if (this.readyState === 'closing' || this.readyState === 'closed') return;
    const opened = this.readyState === 'open'; this.readyState = 'closing';
    if (opened) void screen({ action: 'screen-close', streamId: this.streamId }).catch(() => this.ended());
  }

  receive(data: Uint8Array) {
    if (this.readyState === 'connecting') this.early.push(data); else if (this.readyState === 'open') this.deliver(data);
  }

  ended(error?: string) {
    if (this.readyState === 'closed') return;
    channels.delete(this.streamId); this.early = []; this.error = error ?? null; this.readyState = 'closed';
    if (error) this.onerror?.(new Event('error'));
    this.onclose?.(new CloseEvent('close', { code: error ? 1006 : 1000, reason: error ?? '', wasClean: !error }));
  }

  private deliver(data: Uint8Array) {
    const buffer = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    this.onmessage?.(new MessageEvent('message', { data: buffer }));
  }
}

/** One key for noVNC's sendKey: an X keysym, the physical key (only some servers use it), and down or up. */
export interface KeyStroke { keysym: number; code: string | null; down: boolean }
const XK_SHIFT_L = 0xffe1; const XK_RETURN = 0xff0d;
/** Characters typed with Shift on a US keyboard, which is how a VNC server expects them: Shift held, then the shifted symbol. */
const SHIFTED = /[A-Z~!@#$%^&*()_+{}|:"<>?]/;
/** The keys that type a text. Latin-1 characters are their own keysyms; anything else is sent as Unicode (0x01000000 + its code point). */
export function textKeys(text: string): KeyStroke[] {
  const keys: KeyStroke[] = [];
  for (const char of text) {
    const point = char.codePointAt(0)!; const keysym = (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff) ? point : 0x01000000 + point;
    const shift = SHIFTED.test(char);
    if (shift) keys.push({ keysym: XK_SHIFT_L, code: 'ShiftLeft', down: true });
    keys.push({ keysym, code: null, down: true }, { keysym, code: null, down: false });
    if (shift) keys.push({ keysym: XK_SHIFT_L, code: 'ShiftLeft', down: false });
  }
  return keys;
}
/**
 * The keys that type a password at a locked Mac's login window and press Return. macOS Screen Sharing shows that window
 * only to Apple's viewer (others get black), but takes keys there all the same.
 */
export function unlockKeys(password: string): KeyStroke[] {
  return [...textKeys(password), { keysym: XK_RETURN, code: 'Enter', down: true }, { keysym: XK_RETURN, code: 'Enter', down: false }];
}
/** A tap of Shift: wakes the Mac's displays and brings up its password field without typing anything into it. */
export const WAKE_KEYS: KeyStroke[] = [{ keysym: XK_SHIFT_L, code: 'ShiftLeft', down: true }, { keysym: XK_SHIFT_L, code: 'ShiftLeft', down: false }];
/**
 * Asks whether a computer is locked, one checker for each screen shown: both the check every few seconds and Unlock use
 * it, so their questions can overlap. An answer that comes after a newer question's is dropped for that newer one, in
 * what is shown and in what Unlock is told: on an old "locked" the password would be typed into a Mac unlocked since.
 * `ask` rejects when no answer came, which changes nothing shown and is never told as "locked": undefined, or false when a
 * newer question was answered with unlocked. Null is an answer: it cannot say (its Trace is closed, or too old).
 */
export function lockChecker(ask: () => Promise<boolean | null>, show: (locked: boolean | null) => void): () => Promise<boolean | null | undefined> {
  let asked = 0; let answered = 0; let newest: boolean | null = null;
  return async () => {
    const turn = ++asked; const now = await ask().catch(() => undefined);
    if (now === undefined) return turn < answered && newest === false ? false : undefined;
    if (turn < answered) return newest;
    answered = turn; newest = now; show(now); return now;
  };
}
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/**
 * Wakes a locked Mac, waits for its password field, types the password there and presses Return, then looks again: false
 * once it is unlocked, true if it is still locked, null when it cannot say (or the screen was closed meanwhile), and
 * undefined when it typed nothing, as it could not check first. The computer's viewer and the phone's Screen both unlock
 * with it. No answer types nothing. `sure`: nor does "cannot say" (not sure: the computer's viewer, for a Mac whose Trace
 * never could say, closed or too old). `anyway`: the person was told it could not check and chose to type; only "unlocked"
 * stops that.
 */
export async function unlockScreen(password: string, { send, check, open, sure, anyway }: { send: (keys: KeyStroke[]) => void; check: () => Promise<boolean | null | undefined>; open: () => boolean; sure?: boolean; anyway?: boolean }): Promise<boolean | null | undefined> {
  send(WAKE_KEYS); await wait(1000);
  // Unlocked meanwhile (by someone there): the password would go into whatever is open, a chat among them.
  const before = await check(); if (before === false) return false;
  if (!open()) return null; if (!anyway && (before === undefined || (sure && before === null))) return undefined;
  send(unlockKeys(password));
  // The Mac takes a moment to unlock and to say so.
  for (let tries = 0; tries < 4; tries++) { await wait(1500); if (!open()) return null; const locked = await check(); if (locked !== true) return locked ?? null; }
  return true;
}
