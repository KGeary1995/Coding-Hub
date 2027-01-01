// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudSession } from '../../../shared/cloud-sessions';

const did = vi.hoisted(() => [] as unknown[][]); /** When the earlier messages were read: in the app they are in the list by then. */ const earlier = vi.hoisted(() => ({ read: Promise.resolve() as Promise<void> }));
vi.mock('../../runtime/cloud-sessions', () => new Proxy({}, { has: () => true, get: (_, name) => name === 'then' ? undefined : (...args: unknown[]) => { did.push([name, ...args]); return name === 'watchCloud' ? () => { did.push(['left', ...args]); } : name === 'earlierCloud' ? earlier.read : Promise.resolve(true); }, getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }), ownKeys: () => ['watchCloud','applyCloud', 'changeCloud', 'checkCloud', 'continueHere', 'earlierCloud', 'openCloudSite', 'seenCloud', 'sendCloud', 'removeCloud', 'renameCloud'] }));
vi.mock('../../runtime/use-native-host', () => ({ startSession: async () => {}, removeChannel: () => {}, closeChannel: async () => true, stopSession: async () => true }));
vi.mock('../../runtime/chat-model', () => ({ changeModel: async () => null, useChatModels: () => ({ models: [{ id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }], defaults: { model: 'local-default', effort: 'max' }, error: '' }) }));
import { useCloudStore } from '../../state/cloud-store';
import { useSidebar } from '../../state/sidebar';
import { CloudRow } from '../shell/CloudRow';
import { CloudView, diffSize, toolInput } from './CloudView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let page: HTMLElement;
const claude: CloudSession = { id: 'c1', engine: 'claude', remote: 'session_0123456789', url: '', directory: '/work/alpha', title: 'Failing tests', createdAt: '2026-12-28T00:00:00Z', state: 'done', checkedAt: new Date().toISOString(), unread: false, level: 'edits',
  items: [{ kind: 'user', text: 'Look', at: null }, { kind: 'tool', name: 'Bash', input: '{"command":"npm test"}', output: 'no', failed: true, at: null }, { kind: 'assistant', text: 'Two **fail**.', at: null }, { kind: 'note', text: 'Set model to Opus 5.6 for this session only', at: null }] };
const codex: CloudSession = { ...claude, id: 'x1', engine: 'codex', title: 'Contact page', environment: 'website', items: [{ kind: 'user', text: 'Tidy it', at: null }], diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n-old\n+new\n+more\n' };
const show = async (session: CloudSession, element: React.ReactNode = <CloudView id={session.id} />) => { await act(async () => { useCloudStore.setState({ sessions: [session], loaded: true }); root.render(element); }); };
const button = (name: string | RegExp) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => (typeof name === 'string' ? item.textContent === name || item.getAttribute('aria-label') === name : name.test(item.textContent ?? '')))!;
beforeEach(() => { did.length = 0; page = document.createElement('div'); document.body.append(page); root = createRoot(page); useCloudStore.setState({ busy: {}, errors: {}, said: {}, drafts: {}, notes: {} }); useSidebar.setState({ cloud: null }); });
afterEach(() => { act(() => root.unmount()); page.remove(); });

describe('a Claude Code session in the cloud', () => {
  it('shows what was said, says where it runs and when it was read, and offers a model, the access and a message box', async () => {
    await show(claude); expect(page.textContent).toContain('Claude Code in the cloud, on alpha. Read at'); expect(page.querySelector('.chat-tool')!.className).toContain('error'); expect(page.querySelector('.chat-message.assistant strong')).toBeTruthy(); expect(page.textContent).toContain('Set model to Opus 5.6');
    expect(button('Access: Allow edits. Change it on claude.ai')).toBeTruthy(); expect(page.querySelector('textarea')).toBeTruthy(); expect(did.filter(([name]) => name === 'checkCloud')).toEqual([]);
    expect([...page.querySelectorAll('.chat-input-row [aria-label]')].map((item) => item.getAttribute('aria-label')!.split(':')[0])).toEqual(['Model', 'Access', 'Message to the session in the cloud', 'Send']);
  });
  it('shows a call whose turn was stopped as without a result, also while the session works again', async () => {
    const call = { kind: 'tool' as const, name: 'Bash', input: '{}', at: null }; await show({ ...claude, state: 'working', items: [{ ...call, ended: true }, call] }); expect([...page.querySelectorAll('.chat-tool-state')].map((item) => item.textContent)).toEqual(['no result', 'running…']);
  });
  it('says once, under steps that ran side by side, that their results may be swapped, and that a session may go on by itself', async () => {
    const at = new Date().toISOString(); const call = { kind: 'tool' as const, name: 'Bash', input: '{}', output: 'ok', at }; const notices = () => [...page.querySelectorAll('.chat-thread > .chat-notice')].map((item) => item.textContent!.slice(0, 29));
    await show({ ...claude, items: [call, { ...call, together: true }, { ...call, together: true }, call] }); expect(notices()).toEqual(['These steps ran side by side.']); expect(page.querySelector('.chat-thread > .chat-notice')!.previousElementSibling).toBe(page.querySelectorAll('.chat-message')[2]);
    await show({ ...claude, items: [{ ...call, output: 'Command running in background with ID: b1.' }] }); expect(notices()).toEqual(['Claude started something in t']);
  });
  it('does not take this computer’s own model for the cloud’s', async () => { await show(claude); expect(button(/default/i).getAttribute('aria-label')).toMatch(/^Model: /); expect(page.textContent).not.toContain('local-default'); });
  it('changes the model from the menu, and shows it dimmed until the session took it', async () => {
    await show({ ...claude, model: 'opus' }); await act(async () => { page.querySelector<HTMLButtonElement>('.chat-model:not(.cloud-level)')!.click(); }); await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent!.includes('Sonnet'))!.click(); });
    expect(did.find(([name]) => name === 'changeCloud')).toMatchObject(['changeCloud', 'c1', { model: 'sonnet' }]); await show({ ...claude, model: 'opus', asked: { model: 'sonnet' } }); expect(page.querySelector('.chat-model.asked')).toBeTruthy();
  });
  it('sends on Enter, reads a session not read lately, and says a reply was seen', async () => {
    await show({ ...claude, checkedAt: null, unread: true }); expect(did.map(([name]) => name)).toEqual(expect.arrayContaining(['checkCloud', 'seenCloud'])); await act(async () => { useCloudStore.setState({ drafts: { c1: 'Go on' } }); });
    await act(async () => { page.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); expect(did.at(-1)).toEqual(['sendCloud', 'c1', 'Go on']);
  });
  it('opens on claude.ai and goes on here', async () => { await show(claude); await act(async () => { button('Open on claude.ai').click(); button(/^Continue on/).click(); }); expect(did.map(([name]) => name)).toEqual(expect.arrayContaining(['openCloudSite', 'continueHere'])); });
  it('is followed while it is shown, from when the list is known', async () => {
    useCloudStore.setState({ sessions: [], loaded: false }); await act(async () => { root.render(<CloudView id="c1" />); }); expect(did).toEqual([]); await show(claude); expect(did).toEqual([['watchCloud', 'c1']]); await show({ ...claude, state: 'working' }); expect(did).toHaveLength(1);
    await act(async () => { root.render(<p />); }); expect(did.at(-1)).toEqual(['left', 'c1']);
  });
  it('says a read by itself to nobody, and one asked for with Check now', async () => {
    await show({ ...claude, state: 'working' }); const heard = () => [...page.querySelectorAll('[role="status"], [role="alert"]')].map((item) => item.textContent).join(''); expect(page.textContent).toContain('Read at'); expect(heard()).toBe('');
    await act(async () => { useCloudStore.setState({ busy: { c1: 'reading' } }); }); expect(page.textContent).toContain('Reading it now…'); expect(heard()).toBe(''); await act(async () => { useCloudStore.setState({ busy: {} }); }); expect(heard()).toBe('');
    await act(async () => { button('Check now').click(); }); expect(did.at(-1)).toEqual(['checkCloud', 'c1']); expect(heard()).toMatch(/^Read at /);
  });
  describe('where the thread stands', () => {
    /** happy-dom lays nothing out: the thread is 100 high for each entry, seen through 200. */
    const thread = () => page.querySelector<HTMLElement>('.chat-thread')!; const many = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ kind: 'assistant' as const, text: `Line ${from + index}`, at: null }));
    const scroll = async (top: number) => { await act(async () => { thread().scrollTop = top; thread().dispatchEvent(new Event('scroll', { bubbles: true })); }); };
    beforeEach(() => { vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.querySelectorAll('.chat-message').length * 100; }); vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200); });
    afterEach(() => { vi.restoreAllMocks(); });
    const session = (items: CloudSession['items'], more: Partial<CloudSession> = {}): CloudSession => ({ ...claude, state: 'working', items, ...more });
    it('goes to new entries from its end, and stays for someone who reads further up', async () => {
      await show(session(many(10))); expect(thread().scrollTop).toBe(1000); await scroll(800); await show(session(many(12))); expect(thread().scrollTop).toBe(1200);
      await scroll(1000); await scroll(300); await show(session(many(14))); expect(thread().scrollTop).toBe(300); await scroll(1200); await show(session(many(15))); expect(thread().scrollTop).toBe(1500);
    });
    it('goes to new entries also when the oldest give way to them', async () => { await show(session(many(10))); await scroll(790); await show(session(many(10, 3))); expect(thread().scrollTop).toBe(1000); });
    it('goes to a message of one’s own from anywhere', async () => {
      await show(session(many(10))); await scroll(800); await scroll(300); await act(async () => { useCloudStore.setState({ drafts: { c1: 'Go on' } }); }); await act(async () => { button('Send').click(); }); await act(async () => { useCloudStore.setState({ said: { c1: ['Go on'] } }); }); expect(thread().scrollTop).toBe(1100);
    });
    it('leaves what is read where it is when earlier messages come in above', async () => {
      let read!: () => void; earlier.read = new Promise((done) => { read = done; }); await show(session(many(3), { earlier: true })); await scroll(50); await act(async () => { button('Show earlier messages').click(); useCloudStore.setState((state) => ({ sessions: [...state.sessions] })); });
      await show(session(many(8), { earlier: true })); read(); expect(thread().scrollTop).toBe(550); await show(session(many(9), { earlier: true })); expect(thread().scrollTop).toBe(550);
    });
  });
  it('says one that is gone is gone', async () => { useCloudStore.setState({ sessions: [], loaded: true }); await act(async () => { root.render(<CloudView id="c9" />); }); expect(page.textContent).toContain('no longer listed'); });
});
describe('a Codex task in the cloud', () => {
  it('shows its changes, applies them here, and says it takes no messages', async () => {
    await show(codex); expect(page.textContent).toContain('1 file, 2 lines added, 1 removed'); expect(page.querySelector('.cloud-changes .added')!.textContent).toBe('+new\n'); expect(page.querySelector('textarea')).toBeNull(); expect(page.textContent).toContain('no more messages'); expect(button(/^Continue on/)).toBeUndefined();
    await act(async () => { button(/^Apply to alpha/).click(); }); expect(did.at(-1)).toEqual(['applyCloud', 'x1']);
  });
});
describe('its line in the sidebar', () => {
  it('says it is in the cloud and its state, and opens it', async () => {
    await show({ ...claude, unread: true }, <CloudRow session={{ ...claude, unread: true }} />); const row = page.querySelector<HTMLButtonElement>('[data-cloud="c1"]')!; expect(row.className).toContain('unread'); expect(row.textContent).toContain('Claude Code in the cloud'); expect(row.querySelector('.tr-side-cloud')).toBeTruthy(); await act(async () => { row.click(); }); expect(useSidebar.getState().cloud).toBe('c1');
  });
  it('asks before it leaves the list, and says it is not stopped', async () => {
    await show(claude, <CloudRow session={claude} />); await act(async () => { button('Actions for Failing tests').click(); }); await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent!.includes('Remove from Trace'))!.click(); });
    expect(document.body.textContent).toContain('It is not stopped'); expect(did).toEqual([]); await act(async () => { button('Remove').click(); }); expect(did).toEqual([['removeCloud', 'c1']]);
  });
});
it('reads a tool’s input whatever it is, and counts a diff', () => { expect(toolInput('{"a":1}')).toEqual({ a: 1 }); expect(toolInput('{"a":')).toEqual({ input: '{"a":' }); expect(toolInput('')).toEqual({}); expect(diffSize('')).toBe('0 files, 0 lines added, 0 removed'); });
