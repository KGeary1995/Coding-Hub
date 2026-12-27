// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LinkedComputer } from '../../../shared/remote';

const asked = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../../runtime/use-native-host', () => ({}));
vi.mock('../../state/linked-store', async (original) => { const real = await original<typeof import('../../state/linked-store')>(); return { ...real, refreshLinkedAgents: async () => {}, refreshLinkedProjects: async () => {}, addLinkedChannel: async (id: string, engine: string, agent?: string, chat?: boolean) => { asked.push({ id, engine, agent, chat: chat === true }); } }; });
import { useLinkedStore } from '../../state/linked-store';
import { LinkedChannelMenu } from './ChannelMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const computer: LinkedComputer = { id: 'pc', name: 'Desktop', url: null, linked: true, connected: true, error: null, channels: [] };
let root: Root; let page: HTMLElement;
beforeEach(() => { asked.length = 0; page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
afterEach(() => { act(() => root.unmount()); page.remove(); useLinkedStore.setState({ agents: {} }); });

it('adds a chat on the other computer for an agent that is a chat only, and a terminal for the rest', () => {
  useLinkedStore.setState({ agents: { pc: [{ id: 'aider', name: 'Aider', color: '#7c9cff', initials: 'AI' }, { id: 'strata', name: 'Strata', color: '#5fb3a1', initials: 'ST', chat: true, chatOnly: true }] } });
  act(() => root.render(<LinkedChannelMenu computer={computer} />));
  const choose = (name: string) => { act(() => page.querySelector<HTMLButtonElement>('[aria-label="New channel on Desktop"]')!.click()); const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((button) => button.textContent!.includes(name))!; act(() => item.click()); };
  choose('Strata chat'); choose('Aider');
  expect(asked).toEqual([{ id: 'pc', engine: 'custom', agent: 'strata', chat: true }, { id: 'pc', engine: 'custom', agent: 'aider', chat: false }]);
});
