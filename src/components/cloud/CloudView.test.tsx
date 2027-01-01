// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudSession } from '../../../shared/cloud-sessions';

const did = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../runtime/cloud-sessions', () => new Proxy({}, { has: () => true, get: (_, name) => name === 'then' ? undefined : (...args: unknown[]) => { did.push([name, ...args]); return Promise.resolve(true); }, getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }), ownKeys: () => ['applyCloud', 'changeCloud', 'checkCloud', 'continueHere', 'earlierCloud', 'openCloudSite', 'seenCloud', 'sendCloud', 'removeCloud', 'renameCloud'] }));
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
const show = async (session: CloudSession, element: React.ReactNode = <CloudView id={session.id} />) => { useCloudStore.setState({ sessions: [session], loaded: true }); await act(async () => { root.render(element); }); };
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
