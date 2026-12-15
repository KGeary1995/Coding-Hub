import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../shared/hub';
import type { Session } from '../../shared/types';

/** A page element that keeps its listeners, so tests can send it events. */
class FakeElement {
  listeners: Record<string, ((event: unknown) => void)[]> = {}; className = '';
  addEventListener(type: string, listener: (event: unknown) => void) { (this.listeners[type] ??= []).push(listener); }
  appendChild() {} remove() {}
  emit(type: string, event: unknown = {}) { for (const listener of this.listeners[type] ?? []) listener(event); }
}
const addons: FakeWebgl[] = [];
class FakeWebgl { disposed = false; loss: (() => void) | null = null; constructor() { addons.push(this); } onContextLoss(listener: () => void) { this.loss = listener; } dispose() { this.disposed = true; } }
let osc: ((data: string) => boolean) | null = null;
class FakeTerminal {
  options: Record<string, unknown> = {}; cols = 80; rows = 24; modes = { bracketedPasteMode: false }; unicode = { activeVersion: '6' }; parser = { registerOscHandler: (_code: number, handler: (data: string) => boolean) => { osc = handler; } };
  loadAddon(addon: unknown) { if (addon instanceof FakeWebgl && failLoads) throw new Error('no WebGL'); }
  open() {} onData() {} onTitleChange() {} onResize() {} attachCustomKeyEventHandler() {} writeln() {} write() {} reset() {} focus() {} dispose() {}
  hasSelection() { return false; } clearSelection() {}
}
let failLoads = false;
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: FakeWebgl }));
const copied: string[] = [];
vi.stubGlobal('document', { createElement: () => new FakeElement() });
const written: { data: string; at: number }[] = [];
const submitted: unknown[] = []; const host = { submit: { ok: true, value: 'sent' } as unknown };
vi.stubGlobal('window', { codingHub: { copyText: async (text: string) => { copied.push(text); }, writeSession: async (input: { data: string }) => { written.push({ data: input.data, at: Date.now() }); return { ok: true, value: null }; }, submitSession: async (input: unknown) => { submitted.push(input); return host.submit; }, resizeSession: async () => ({ ok: true, value: null }) } });

const { focusTerminal, getTerminal, onWebGLContextLost, releaseRemovedTerminals, routeTerminalEvent, submitTerminal, untabTerminal, TERMINAL_KEYS_ID } = await import('./terminals');
const { useHubStore } = await import('../state/hub-store');
const { createSession, useWorkspaceStore } = await import('../state/workspace-store');

const webgl = (on: boolean) => useHubStore.setState({ preferences: { ...DEFAULT_PREFERENCES, terminalWebGL: on } });
const terminalFor = (session: Session) => { useWorkspaceStore.setState((state) => ({ sessions: [...state.sessions, session] })); return getTerminal(session) as unknown as { element: FakeElement; webgl?: FakeWebgl }; };

describe('WebGL terminals', () => {
  // Each test an hour after the last, so losses counted in one do not count in the next.
  let clock = Date.now();
  beforeEach(() => { vi.useFakeTimers({ now: clock += 60 * 60 * 1000 }); addons.length = 0; failLoads = false; webgl(true); });
  afterEach(() => { releaseRemovedTerminals([]); onWebGLContextLost(null); vi.useRealTimers(); });
  it('go back to the DOM renderer at once when the graphics context is lost, and use WebGL again a little later', async () => {
    let reported = 0; onWebGLContextLost(() => { reported++; });
    const entry = terminalFor(createSession('claude')); const first = entry.webgl!; expect(first).toBeInstanceOf(FakeWebgl);
    entry.element.emit('webglcontextlost'); await vi.advanceTimersByTimeAsync(0);
    expect(first.disposed).toBe(true); expect(entry.webgl).toBeUndefined(); expect(reported).toBe(1);
    // The addon's own notice 3 s later changes nothing more.
    first.loss?.(); expect(reported).toBe(1);
    await vi.advanceTimersByTimeAsync(5000); expect(entry.webgl).toBeInstanceOf(FakeWebgl); expect(entry.webgl).not.toBe(first);
  });
  it('stay on the DOM renderer after three losses within ten minutes', async () => {
    const entry = terminalFor(createSession('codex'));
    for (let loss = 0; loss < 3; loss++) { entry.webgl!.loss!(); await vi.advanceTimersByTimeAsync(5000); }
    expect(entry.webgl).toBeUndefined(); expect(terminalFor(createSession('claude')).webgl).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000); expect(terminalFor(createSession('claude')).webgl).toBeInstanceOf(FakeWebgl);
  });
  it('count one GPU reset that loses every terminal\'s context as one loss', async () => {
    let reported = 0; onWebGLContextLost(() => { reported++; });
    const entries = [terminalFor(createSession('claude')), terminalFor(createSession('codex')), terminalFor(createSession('claude'))];
    const before = entries.map((entry) => entry.webgl!);
    for (const entry of entries) entry.element.emit('webglcontextlost'); await vi.advanceTimersByTimeAsync(0);
    expect(entries.every((entry) => entry.webgl === undefined)).toBe(true); expect(reported).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    entries.forEach((entry, index) => { expect(entry.webgl).toBeInstanceOf(FakeWebgl); expect(entry.webgl).not.toBe(before[index]); });
  });
  it('follow the setting when it changes, also for terminals made before the settings loaded', () => {
    webgl(false); const entry = terminalFor(createSession('claude')); expect(entry.webgl).toBeUndefined();
    webgl(true); expect(entry.webgl).toBeInstanceOf(FakeWebgl);
    const addon = entry.webgl!; webgl(false); expect(addon.disposed).toBe(true); expect(entry.webgl).toBeUndefined();
  });
  it('keep drawing without WebGL when it cannot be loaded', () => {
    failLoads = true; const entry = terminalFor(createSession('claude')); expect(entry.webgl).toBeUndefined(); expect(addons[0].disposed).toBe(true);
  });
});

describe('a channel removed from the workspace', () => {
  it('takes its failed check and its undo notice with it, so a bot’s chat made again under the same id starts clean', async () => {
    const { receiveAutoCheck, useAutoCheckStore } = await import('../state/auto-check-store'); const { setUndoNotice, useUndoStore } = await import('../state/undo-store');
    const check = (sessionId: string) => ({ folder: '/p', sessionId, state: 'failed', command: 'npm test', summary: 'npm test failed.' }) as Parameters<typeof receiveAutoCheck>[0];
    for (const id of ['bot-chat', 'other']) { receiveAutoCheck(check(id)); setUndoNotice(id, { text: 'Files restored.', failed: false }); }
    releaseRemovedTerminals(['other']);
    expect(Object.keys(useAutoCheckStore.getState().bySession)).toEqual(['other']); expect(Object.keys(useUndoStore.getState().notices)).toEqual(['other']);
    // That a check has run since Trace started (Getting started's step) is kept.
    expect(useAutoCheckStore.getState().ran).toBe(true);
  });
});

describe('the terminals’ font size', () => {
  afterEach(() => { releaseRemovedTerminals([]); useHubStore.setState({ preferences: DEFAULT_PREFERENCES, builtInScreen: null }); });
  it('is one smaller on the computer’s own screen and follows the window to a monitor and back', () => {
    const entry = terminalFor(createSession('claude')) as unknown as { terminal: FakeTerminal };
    // The host says so once the window has loaded: a terminal already open follows.
    useHubStore.setState({ builtInScreen: true }); expect(entry.terminal.options.fontSize).toBe(DEFAULT_PREFERENCES.terminalFontSize - 1);
    useHubStore.setState({ builtInScreen: false }); expect(entry.terminal.options.fontSize).toBe(DEFAULT_PREFERENCES.terminalFontSize);
    useHubStore.setState({ builtInScreen: true }); expect(entry.terminal.options.fontSize).toBe(DEFAULT_PREFERENCES.terminalFontSize - 1);
    // Electron cannot tell: by the screen's width, and this test window has none to measure, so as set.
    useHubStore.setState({ builtInScreen: null }); expect(entry.terminal.options.fontSize).toBe(DEFAULT_PREFERENCES.terminalFontSize);
  });
});

describe('a CLI setting the clipboard (OSC 52)', () => {
  afterEach(() => { releaseRemovedTerminals([]); copied.length = 0; });
  const request = btoa('copied text');
  it('is honoured just after a key press in Claude Code and Codex channels, never in a plain terminal', () => {
    const agent = terminalFor(createSession('claude')); agent.element.emit('keydown'); osc!(`c;${request}`); expect(copied).toEqual(['copied text']);
    const shell = terminalFor(createSession('shell')); shell.element.emit('keydown'); osc!(`c;${request}`); expect(copied).toEqual(['copied text']);
  });
});

describe('a request Trace types into an agent’s terminal', () => {
  afterEach(() => { releaseRemovedTerminals([]); written.length = 0; submitted.length = 0; host.submit = { ok: true, value: 'sent' }; });
  it('goes to the host, which holds it while the person has a half-typed line there, never as keys from the window', async () => {
    const session = { ...createSession('codex'), status: 'running' as const, runId: 'r1' }; const { terminal } = terminalFor(session) as unknown as { terminal: { modes: { bracketedPasteMode: boolean } } };
    routeTerminalEvent({ type: 'started', sessionId: session.id, runId: 'r1', engine: 'codex', pid: 1, cwd: '/p' } as never);
    terminal.modes.bracketedPasteMode = true;
    expect(await submitTerminal(session.id, 'Fix sum.js')).toBe(true);
    expect(submitted).toEqual([{ sessionId: session.id, runId: 'r1', text: 'Fix sum.js', bracketed: true }]); expect(written).toEqual([]);
    // Held behind the person's draft: it goes in once they send or clear their line, so it counts as sent.
    host.submit = { ok: true, value: 'held' }; expect(await submitTerminal(session.id, 'Save a handoff.')).toBe(true);
    host.submit = { ok: false, error: { code: 'SESSION_STOPPING', message: 'This channel is stopping.' } }; expect(await submitTerminal(session.id, 'Too late.')).toBe(false);
  });
  it('is not sent to a channel that is not running', async () => {
    const session = createSession('claude'); terminalFor(session);
    expect(await submitTerminal(session.id, 'Fix sum.js')).toBe(false); expect(submitted).toEqual([]);
  });
});

describe('a terminal and the Tab key (audit 1.72 A1)', () => {
  it('is no Tab stop, so Tab through the channels never ends in one, and says how its keys work', () => {
    const attributes: Record<string, string> = {}; const textarea = { tabIndex: 0, setAttribute: (name: string, value: string) => { attributes[name] = value; } } as unknown as HTMLTextAreaElement;
    untabTerminal(textarea);
    expect(textarea.tabIndex).toBe(-1); expect(attributes['aria-describedby']).toBe(TERMINAL_KEYS_ID);
    expect(() => untabTerminal(undefined)).not.toThrow();
  });
});

describe('focusing a chat channel whose view is still loading', () => {
  it('waits for the lazily drawn chat, then focuses its message box, and gives up once the focus has moved on', () => {
    const page = document as unknown as { querySelector: (selector: string) => unknown; activeElement: unknown }; const frames: (() => void)[] = [];
    vi.stubGlobal('CSS', { escape: (text: string) => text }); vi.stubGlobal('requestAnimationFrame', (run: () => void) => { frames.push(run); return frames.length; });
    let chat: unknown = null; const focused: string[] = []; page.activeElement = 'tile';
    page.querySelector = () => chat;
    focusTerminal('chat-1'); expect(frames).toHaveLength(1); frames.shift()!(); expect(frames).toHaveLength(1);
    const box = { focus: () => focused.push('box'), scrollIntoView: () => {} };
    chat = { querySelector: (selector: string) => selector === 'textarea' ? box : null }; frames.shift()!();
    expect(focused).toEqual(['box']); expect(frames).toHaveLength(0);
    // The person moved on before it loaded: nothing takes the focus from them.
    chat = null; focusTerminal('chat-2'); page.activeElement = 'elsewhere'; frames.shift()!(); expect(frames).toHaveLength(0);
    // It never loads: tried for a while, then given up.
    page.activeElement = 'tile'; focusTerminal('chat-3', 3); let ran = 0; while (frames.length) { frames.shift()!(); ran++; } expect(ran).toBe(3);
  });
});
