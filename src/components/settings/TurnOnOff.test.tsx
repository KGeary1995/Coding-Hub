// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const { workbench } = vi.hoisted(() => ({ workbench: vi.fn(async () => ({ agents: [] })) }));
vi.mock('../../runtime/workbench', async (original) => ({ ...await original<object>(), workbench }));
import { TurnOnOff } from './AgentsSection';

it('turns an added agent off when it is on, and on (which the host confirms) when it is off', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); const root = createRoot(host);
  for (const [on, label, action] of [[true, 'Turn off', 'agent-deactivate'], [false, 'Turn on', 'agent-activate']] as const) {
    act(() => root.render(<TurnOnOff id="aider" on={on} />)); const button = host.querySelector('button')!; expect(button.textContent).toBe(label);
    await act(async () => button.click()); expect(workbench).toHaveBeenLastCalledWith({ action, id: 'aider' });
  }
  act(() => root.unmount());
});
