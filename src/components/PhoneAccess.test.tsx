// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RemoteStatus } from '../../shared/remote';

const ask = vi.hoisted(() => vi.fn()); vi.mock('../runtime/workbench', () => ({ workbench: ask }));
import { phoneReachSaid } from '../state/phone-reach';
import { PhoneAccessCard } from './PhoneAccess';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** Set up, served and used: the card asks for nothing by itself then. */
const status: RemoteStatus = { enabled: true, listening: true, port: 47821, url: 'https://desk.home.ts.net/', error: null, pairing: null, serveProblem: null, unreachable: null,
  devices: [{ id: 'a', name: 'Phone', createdAt: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-25T00:00:00.000Z', notifications: true, kind: 'phone', canRun: true }],
  tailscale: { installed: true, running: true, host: 'desk.home.ts.net', serving: true, funnel: false, error: null } };
let root: Root; let page: HTMLElement;
beforeEach(() => { ask.mockReset(); ask.mockResolvedValue(status); page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
afterEach(() => { act(() => { phoneReachSaid(null); root.unmount(); }); page.remove(); });

it('an open Phone access card says that phones are out of reach as it happens, and takes it back, reading its state again each time', async () => {
  await act(async () => { root.render(<PhoneAccessCard />); }); expect(page.querySelector('[role=alert]')).toBeNull(); expect(ask).toHaveBeenCalledTimes(1);
  await act(async () => { phoneReachSaid({ kind: 'network', phones: true }); }); expect(page.querySelector('[role=alert]')?.textContent).toMatch(/Your phone can’t reach this computer\..*different network.*from now on instead/); expect(ask).toHaveBeenCalledTimes(2);
  await act(async () => { phoneReachSaid(null); }); expect(page.querySelector('[role=alert]')).toBeNull(); expect(ask).toHaveBeenCalledTimes(3);
});
