import { describe, expect, it } from 'vitest';
import { remoteStep, restartRefusal, updateRefusal, type RemoteGate } from './remote-update';

const gate = (fields: Partial<RemoteGate> = {}): RemoteGate => ({ keptStop: false, closing: false, blocked: null, kept: 0, ...fields });
const blocked: RemoteGate['blocked'] = { channels: [{ name: 'CH2 · Secret plan', starting: false }], work: ['signIn'] };

describe('a restart or update another computer asks for', () => {
  it('restarts with kept channels running, but not while quitting, installing or cutting off work', () => {
    expect(restartRefusal(gate({ kept: 3 }))).toBeNull();
    expect(restartRefusal(gate({ closing: true }))).toMatchObject({ reason: 'closing' });
    expect(restartRefusal(gate({ blocked }))).toEqual({ reason: 'running', message: 'The restart there waits for 1 channel and an account sign-in. Stop each one there or let it finish, then try again.' });
  });
  it('updates with kept channels running (Windows, and a Mac outside App Translocation: runnerOutlivesUpdate)', () => {
    expect(updateRefusal(gate({ kept: 2 }), false)).toBeNull();
    expect(updateRefusal(gate({ blocked, kept: 2 }), true)).toMatchObject({ reason: 'running', message: expect.stringMatching(/^The update there waits for 1 channel and an account sign-in\./) });
  });
  it('asks before an update stops kept channels (a Mac in App Translocation), and goes ahead once confirmed', () => {
    const mac = gate({ keptStop: true, kept: 2 });
    expect(updateRefusal(mac, false)).toMatchObject({ reason: 'kept', message: expect.stringMatching(/^2 channels there are kept running .* updating stops them\. Agents start again/) });
    expect(updateRefusal(gate({ keptStop: true, kept: 1 }), false)!.message).toMatch(/^1 channel there is kept running .*App Translocation.* stops it\./);
    expect(updateRefusal(mac, true)).toBeNull();
    // Nothing kept: nothing to confirm. Confirming never lets through what else would be cut off.
    expect(updateRefusal(gate({ keptStop: true }), false)).toBeNull();
    expect(updateRefusal(gate({ keptStop: true, kept: 2, blocked }), true)).toMatchObject({ reason: 'running' });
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
