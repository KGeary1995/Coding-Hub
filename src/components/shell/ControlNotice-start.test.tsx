// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const { workbench, resumeChannels } = vi.hoisted(() => ({ workbench: vi.fn(), resumeChannels: vi.fn(async () => {}) }));
vi.mock('../../runtime/workbench', () => ({ workbench }));
vi.mock('../../runtime/use-native-host', () => ({ resumeChannels }));
import { ControlNotice, resetControlNotice } from './ControlNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { resetControlNotice(); vi.clearAllMocks(); });
async function shown(answer: unknown) {
  workbench.mockResolvedValue(answer); const host = document.createElement('div'); const root = createRoot(host);
  await act(async () => { root.render(<ControlNotice />); }); return { host, root };
}

it('starts the channels an update left stopped, once, and goes away', async () => {
  const { host, root } = await shown({ message: 'Trace was updated to 1.94.0 when you quit. Its 2 channels were not started again.', start: { sessions: ['a', 'b'], interrupted: ['b'] } });
  expect(host.textContent).toContain('Trace was updated'); expect(host.textContent).not.toContain('From another computer');
  const button = host.querySelector<HTMLButtonElement>('footer button')!; expect(button.textContent).toBe('Start them again'); expect(resumeChannels).not.toHaveBeenCalled();
  act(() => button.click());
  expect(resumeChannels).toHaveBeenCalledExactlyOnceWith(['a', 'b'], [], ['b']); expect(host.textContent).toBe(''); act(() => root.unmount());
});
it('offers no start for what another computer did, and Dismiss closes it', async () => {
  const { host, root } = await shown({ message: 'Restarted from Laptop.' });
  expect(host.textContent).toContain('From another computer'); expect(host.querySelector('footer')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('header button')!.click()); expect(host.textContent).toBe(''); expect(resumeChannels).not.toHaveBeenCalled(); act(() => root.unmount());
});
