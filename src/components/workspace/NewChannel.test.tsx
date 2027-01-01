// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const did = vi.hoisted(() => [] as unknown[][]); const listed = vi.hoisted(() => [] as unknown[][]); const unlisted = vi.hoisted(() => ({ now: false, defaults: undefined as { model: string } | undefined }));
vi.mock('../../runtime/cloud-sessions', () => ({ startInCloud: async (directory: string) => { did.push(['cloud', directory]); return true; }, addCloud: async (...args: unknown[]) => { did.push(['add', ...args]); return true; } }));
vi.mock('../../runtime/new-channel', async (original) => ({ ...await original<typeof import('../../runtime/new-channel')>(), startNewChannel: async (directory: string) => { did.push(['here', directory]); return true; } }));
vi.mock('../../runtime/use-native-host', () => ({ startSession: async () => {}, removeChannel: () => {}, closeChannel: async () => true, stopSession: async () => true }));
vi.mock('../../runtime/chat-model', () => ({ changeModel: async () => null, useChatModels: (...args: unknown[]) => { listed.push(args); return unlisted.now ? { models: null, error: 'Sign in first.' } : { models: [{ id: 'one', name: 'Model One', efforts: ['low', 'high'] }], defaults: unlisted.defaults, error: '' }; } }));
import { DEFAULT_CHOICE, modelKey, useNewChannel } from '../../runtime/new-channel';
import { CLOUD_DEFAULT, useCloudChoice } from '../../state/cloud-store';
import { useSidebar } from '../../state/sidebar';
import { useWorkspaceStore } from '../../state/workspace-store';
import { useLinkedStore } from '../../state/linked-store';
import { NewChannel } from './NewChannel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let page: HTMLElement;
const pick = (name: string) => page.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!; const words = (name: string) => [...pick(name).options].map((option) => option.textContent);
const set = async (field: HTMLSelectElement | HTMLInputElement, value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value); field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }); };
const press = async (name: string) => { await act(async () => { [...page.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent!.trim() === name)!.click(); }); }; const startable = () => ![...page.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent!.trim() === 'Start')!.disabled;
const show = async (engine: 'claude' | 'codex' | 'gemini' | 'custom', cloud = true) => { useNewChannel.setState({ text: 'Fix it', images: [], step: '', error: '', cloud, choice: { ...DEFAULT_CHOICE, engine } }); await act(async () => { root.render(<NewChannel />); }); };
const button = () => page.querySelector<HTMLButtonElement>('.chat-model')!; const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
const chooseModel = async (label: string) => { await act(async () => { button().click(); }); await act(async () => { items().find((item) => item.textContent!.startsWith(label))!.click(); }); };
beforeEach(() => {
  did.length = 0; page = document.createElement('div'); document.body.append(page); root = createRoot(page); useCloudChoice.setState(CLOUD_DEFAULT);
  useWorkspaceStore.setState({ persistenceReady: true, rootDirectory: '/alpha', sessions: [], tiles: [], focusedSessionId: null, activeView: 'workspace' }); useSidebar.setState({ grid: false, finished: [], elsewhere: null, project: null, kind: 'chat', cloud: null });
});
afterEach(() => { act(() => root.unmount()); page.remove(); });

describe('starting in the cloud from the start screen', () => {
  it('is one of the places it works, and asks what the cloud asks', async () => {
    await show('claude', false); expect(words('Where it works')).toEqual(['Project folder', 'Its own copy', 'In the cloud']); expect(words('What it may do')).toContain('Full access');
    await set(pick('Where it works'), 'cloud'); expect(words('What it may do')).toEqual(['Plan only', 'Allow edits', 'Auto']); expect(page.querySelector('.chat-model')).toBeTruthy(); expect(page.textContent).toContain('It works on a copy from GitHub');
    await set(pick('What it may do'), 'auto'); expect(useCloudChoice.getState().level).toBe('auto'); expect(useNewChannel.getState().choice.level).toBe('edits'); await press('Start'); expect(did).toEqual([['cloud', '/alpha']]);
  });
  it.each(['claude', 'gemini'] as const)('takes a model for a %s session, and its default again, apart from the one for this computer', async (engine) => {
    await show(engine); await chooseModel('Model One'); expect(useCloudChoice.getState().models[engine]?.model).toBe('one'); if (engine === 'claude') { await chooseModel('High'); expect(useCloudChoice.getState().models.claude).toMatchObject({ model: 'one', effort: 'high' }); }
    await chooseModel('Default model'); expect(useCloudChoice.getState().models[engine]?.model).toBeUndefined(); expect(useCloudChoice.getState().models[engine]?.effort).toBeUndefined(); expect(useNewChannel.getState().choice.models).toBeUndefined();
  });
  it('goes back to this computer with the choice it had', async () => { await show('claude'); await set(pick('Where it works'), 'copy'); expect(useNewChannel.getState()).toMatchObject({ cloud: false, choice: { copy: true } }); await press('Start'); expect(did).toEqual([['here', '/alpha']]); });
  it('asks Codex’s environment and nothing Codex does not take', async () => {
    await show('codex'); expect(pick('What it may do')).toBeNull(); expect(page.querySelector('.chat-model')).toBeNull(); expect(startable()).toBe(false);
    await set(page.querySelector<HTMLInputElement>('input[aria-label="Codex environment"]')!, 'website'); expect(useCloudChoice.getState().environments).toEqual({ '/alpha': 'website' }); expect(startable()).toBe(true);
  });
  it('gives Gemini a model and its two levels, and says it is a terminal', async () => { useCloudChoice.setState({ level: 'auto' }); await show('gemini'); expect(words('What it may do')).toEqual(['Plan only', 'Allow edits']); expect(pick('What it may do').value).toBe('edits'); expect(page.querySelector('.chat-model')).toBeTruthy(); expect(page.textContent).toContain('opens in a terminal'); expect(page.textContent).not.toContain('Add a session'); });
  it('takes no files or pictures along, and says so', async () => { await show('claude'); await act(async () => { useNewChannel.setState({ images: [{ mediaType: 'image/png', data: 'AA==' }] }); }); expect(startable()).toBe(false); expect(page.textContent).toContain('cannot go to the cloud'); });
  it('lists a session started elsewhere by its link', async () => { await show('claude'); await press('Add a session you already started'); await set(page.querySelector<HTMLInputElement>('input[aria-label="Link of the session"]')!, 'https://claude.ai/code/session_0123456789'); await press('Add'); expect(did).toEqual([['add', 'https://claude.ai/code/session_0123456789', '/alpha']]); });
});

describe('the model and effort of a chat before it starts', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('comes after the agent and before what it may do (%s), here and in the cloud', async (engine) => {
    const order = () => [...page.querySelectorAll<HTMLElement>('.tr-new-picks [aria-label]')].map((item) => item.getAttribute('aria-label')!.split(':')[0]);
    await show(engine, false); expect(order()).toEqual(['Project', 'Agent and account', 'Model', 'What it may do', 'Where it works']);
    await show(engine); expect(order()).toEqual(engine === 'codex' ? ['Project', 'Agent and account', 'Codex environment', 'Where it works'] : ['Project', 'Agent and account', 'Model', 'What it may do', 'Where it works']);
  });
  const checked = () => items().filter((item) => item.getAttribute('aria-checked') === 'true').map((item) => item.textContent);
  it.each(['claude', 'codex', 'gemini'] as const)('is chosen on the start screen for %s, kept for it alone, and can go back to its default', async (engine) => {
    await show(engine, false); expect(button().textContent).toContain('Default model'); await chooseModel('Model One'); expect(useNewChannel.getState().choice.models).toMatchObject({ [modelKey({ engine })]: { model: 'one' } }); expect(button().getAttribute('aria-label')).toMatch(/^Model: /); expect(button().textContent).not.toContain('Default model');
    if (engine !== 'gemini') { await chooseModel('High'); expect(useNewChannel.getState().choice.models).toEqual({ [modelKey({ engine })]: { model: 'one', effort: 'high' } }); }
    await act(async () => { useNewChannel.setState({ choice: { ...useNewChannel.getState().choice, engine: engine === 'claude' ? 'codex' : 'claude' } }); }); expect(button().textContent).toContain('Default model');
    await act(async () => { useNewChannel.setState({ choice: { ...useNewChannel.getState().choice, engine } }); }); await chooseModel('Default model'); expect(useNewChannel.getState().choice.models).toEqual({}); await act(async () => { button().click(); }); expect(checked()[0]).toContain('Default model');
  });
  it.each(['claude', 'codex'] as const)('takes an effort for %s on its default model, and lets it go with Default model', async (engine) => {
    await show(engine, false); await chooseModel('Model One'); await chooseModel('Default model'); await act(async () => { useNewChannel.setState({ choice: { ...useNewChannel.getState().choice, models: { [modelKey({ engine })]: { effort: 'high' } } } }); }); expect(button().getAttribute('aria-label')).toContain('High effort');
    await chooseModel('Default model'); expect(useNewChannel.getState().choice.models).toEqual({}); expect(button().getAttribute('aria-label')).not.toContain('High effort');
  });
  it.each(['claude', 'codex'] as const)('names the model %s starts with by itself, and offers that one’s efforts', async (engine) => {
    unlisted.defaults = { model: 'one' }; try { await show(engine, false); await act(async () => { button().click(); }); expect(items()[0].textContent).toBe('Default modelone'); const efforts = items().filter((item) => item.getAttribute('aria-label')?.endsWith(' effort')).map((item) => item.textContent); expect(efforts).toEqual(['Low', 'High']); } finally { unlisted.defaults = undefined; }
  });
  it.each(['claude', 'codex', 'gemini'] as const)('says so when %s on another computer did not list its models', async (engine) => {
    useLinkedStore.setState({ computers: [{ id: 'mini', name: 'Mini', url: null, linked: true, connected: true, error: null, channels: [] }] as never }); useSidebar.setState({ elsewhere: 'mini' }); await show(engine, false); const away = listed.at(-1)![3] as { read: () => Promise<unknown> };
    (window as { codingHub?: unknown }).codingHub = { workbench: async () => ({ ok: true, value: { models: [], unlisted: true } }) }; try { await expect(away.read()).rejects.toThrow(/on Mini did not list its models/); } finally { delete (window as { codingHub?: unknown }).codingHub; useLinkedStore.setState({ computers: [] }); }
  });
  it.each(['claude', 'codex', 'gemini'] as const)('lets a model chosen for %s go though its models cannot be listed now', async (engine) => {
    await show(engine, false); await chooseModel('Model One'); unlisted.now = true; try { await chooseModel('Default model'); await act(async () => { button().click(); }); expect(document.body.textContent).toContain('The models could not be listed'); } finally { unlisted.now = false; } expect(useNewChannel.getState().choice.models).toEqual({});
  });
  it.each(['claude', 'codex', 'gemini'] as const)('asks another computer for the models of %s there, and keeps that choice apart from the one here', async (engine) => {
    useLinkedStore.setState({ computers: [{ id: 'mini', name: 'Mini', url: null, linked: true, connected: true, error: null, channels: [] }] as never }); useSidebar.setState({ elsewhere: 'mini' }); await show(engine, false); await chooseModel('Model One');
    expect(useNewChannel.getState().choice.models).toEqual({ [modelKey({ engine }, 'mini')]: { model: 'one' } }); expect(listed.at(-1)![3]).toMatchObject({ id: expect.stringMatching(/^mini\|/), read: expect.any(Function) }); useLinkedStore.setState({ computers: [] });
  });
});
