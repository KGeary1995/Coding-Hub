import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callWork, listProjects } from './project';

describe('the phone’s Project screens', () => {
  beforeEach(() => {
    const kept = new Map<string, string>([['trace-remote-token', 'key']]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('posts each family to its own route with the phone’s key, and gives back what the computer said', async () => {
    const seen: { url: string; body: unknown; auth: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { seen.push({ url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).Authorization }); return new Response(JSON.stringify({ ok: url }), { status: 200 }); });
    expect(await callWork('repository', { action: 'status', directory: '/p' })).toEqual({ ok: '/api/repository' }); await callWork('checks', { action: 'list' }); await callWork('backups', { action: 'list' });
    expect(seen.map((item) => item.url)).toEqual(['/api/repository', '/api/checks', '/api/backups']); expect(seen[0]).toMatchObject({ body: { action: 'status', directory: '/p' }, auth: 'Bearer key' });
  });
  it('shows the computer’s refusal in its own words, and tells an update when a Trace has none of the routes', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'That folder is not one of this computer’s projects.' }), { status: 400 }));
    await expect(callWork('repository', { action: 'status', directory: '/x' })).rejects.toThrow('That folder is not one of this computer’s projects.');
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }));
    await expect(callWork('repository', { action: 'status', directory: '/x' })).rejects.toThrow('Update Trace on the computer to use its projects from here.');
    await expect(callWork('checks', { action: 'list' })).rejects.toThrow('to use its project checks from here.'); await expect(callWork('backups', { action: 'list' })).rejects.toThrow('to use its backups from here.');
    await expect(listProjects()).rejects.toThrow('Update Trace on the computer to see its projects from here.');
  });
  it('lists the computer’s projects, none from one that sends none', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ projects: [{ directory: '/p', name: 'p', open: true }] }), { status: 200 })); expect(await listProjects()).toEqual([{ directory: '/p', name: 'p', open: true }]);
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 })); expect(await listProjects()).toEqual([]);
  });
});
