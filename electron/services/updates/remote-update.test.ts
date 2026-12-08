import { describe, expect, it } from 'vitest';
import { remoteStep, restartRefusal, updateRefusal, type RemoteGate } from './remote-update';

const gate = (fields: Partial<RemoteGate> = {}): RemoteGate => ({ platform: 'win32', closing: false, blocked: false, kept: 0, ...fields });

describe('a restart or update another computer asks for', () => {
  it('restarts with kept channels running, but not while quitting, installing or cutting off work', () => {
    expect(restartRefusal(gate({ kept: 3 }))).toBeNull();
    expect(restartRefusal(gate({ closing: true }))).toMatchObject({ reason: 'closing' });
    expect(restartRefusal(gate({ blocked: true }))).toMatchObject({ reason: 'running', message: expect.stringContaining('cut off') });
  });
  it('updates Windows with kept channels running (its runner is outside the install folder)', () => {
    expect(updateRefusal(gate({ kept: 2 }), false)).toBeNull();
    expect(updateRefusal(gate({ blocked: true, kept: 2 }), true)).toMatchObject({ reason: 'running' });
  });
  it('asks before a Mac update stops kept channels, and goes ahead once confirmed', () => {
    const mac = gate({ platform: 'darwin', kept: 2 });
    expect(updateRefusal(mac, false)).toMatchObject({ reason: 'kept', message: expect.stringMatching(/^2 channels there are kept running .* updating stops them\. Agents start again/) });
    expect(updateRefusal(gate({ platform: 'darwin', kept: 1 }), false)!.message).toMatch(/^1 channel there is kept running .* stops it\./);
    expect(updateRefusal(mac, true)).toBeNull();
    // Nothing kept: nothing to confirm. Confirming never lets through what else would be cut off.
    expect(updateRefusal(gate({ platform: 'darwin' }), false)).toBeNull();
    expect(updateRefusal(gate({ platform: 'darwin', kept: 2, blocked: true }), true)).toMatchObject({ reason: 'running' });
  });
  it('walks the updater: check, download, install; waits on one under way; and goes on from where an error left it', () => {
    for (const phase of ['idle', 'current'] as const) expect(remoteStep(phase, 'idle', false)).toBe('check');
    expect(remoteStep('available', 'available', false)).toBe('download');
    expect(remoteStep('ready', 'ready', false)).toBe('install');
    for (const phase of ['checking', 'downloading'] as const) expect(remoteStep(phase, 'idle', false)).toBe('wait');
    expect(remoteStep('available', 'available', true)).toBe('wait');
    expect(remoteStep('installing', 'ready', false)).toBe('busy');
    expect(remoteStep('error', 'idle', false)).toBe('check'); expect(remoteStep('error', 'available', false)).toBe('download'); expect(remoteStep('error', 'ready', false)).toBe('install');
  });
});
