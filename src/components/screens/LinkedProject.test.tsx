import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedComputer } from '../../../shared/remote';

const workbench = vi.fn();
vi.mock('../../runtime/workbench', () => ({ workbench }));
const { LinkedProject, linkedSurface } = await import('./LinkedProject');
const computer: LinkedComputer = { id: '11111111-1111-4111-8111-111111111111', name: 'MacBook', url: null, linked: true, connected: true, error: null, channels: [] };

describe('another computer’s projects on its tab', () => {
  it('sends each request through the link by its family, and lists that computer’s projects', async () => {
    workbench.mockResolvedValue({ ok: true }); const surface = linkedSurface(computer);
    await surface.call('repository', { action: 'ship-ask', directory: '/p', step: 'push', remote: 'origin' }); await surface.call('checks', { action: 'list' });
    expect(workbench).toHaveBeenNthCalledWith(1, { action: 'linked-work', id: computer.id, family: 'repository', request: { action: 'ship-ask', directory: '/p', step: 'push', remote: 'origin' } });
    expect(workbench).toHaveBeenNthCalledWith(2, { action: 'linked-work', id: computer.id, family: 'checks', request: { action: 'list' } });
    workbench.mockResolvedValue([{ directory: '/p', name: 'p', open: true }]); expect(await surface.projects()).toEqual([{ directory: '/p', name: 'p', open: true }]); expect(workbench).toHaveBeenLastCalledWith({ action: 'linked-projects', id: computer.id });
    expect(surface).toMatchObject({ canRun: true, computer: 'MacBook' });
  });
  it('passes on the words of an older Trace that has no such routes', async () => {
    workbench.mockRejectedValue(new Error('Update Trace on MacBook to use its repository from here.')); await expect(linkedSurface(computer).call('repository', { action: 'log', directory: '/p' })).rejects.toThrow('Update Trace on MacBook to use its repository from here.');
  });
  it('is a labelled region for that computer', () => { expect(renderToStaticMarkup(<LinkedProject computer={computer} />)).toContain('aria-label="Projects on MacBook"'); });
});
