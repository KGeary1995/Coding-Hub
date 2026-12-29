import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TailscaleState } from '../../../shared/remote';
import { PhoneReach } from './phone-reach';

let root: string; beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-reach-')); }); afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const state = (more: Partial<TailscaleState>): TailscaleState => ({ installed: true, running: true, host: 'desk.home.ts.net', serving: true, funnel: false, error: null, ...more });
const phone = { kind: 'phone' as const, lastSeen: '2026-12-25T00:00:00.000Z' }; const fresh = { kind: 'phone' as const, lastSeen: null };
const elsewhere = state({ host: 'desk.work.ts.net', serving: false });
/** Checks a minute apart, as Trace makes them. */
const watch = () => { const changed = vi.fn(); const reach = new PhoneReach(root, changed); let now = Date.parse('2026-12-27T00:00:00Z'); return { changed, reach, look: (tailscale: TailscaleState, times = 1, devices: { kind: 'phone' | 'computer'; lastSeen: string | null }[] = [phone], enabled = true, apart = 60_000) => { for (let i = 0; i < times; i++) { now += apart; reach.look(tailscale, enabled, devices, now); } return reach.problem; } }; };

describe('whether paired devices reach this computer', () => {
  it('says once that Tailscale is on another network, remembered through a restart of Trace, and that it is over at once', () => {
    expect(watch().look(state({}))).toBeNull();
    const { look, changed } = watch(); expect(look(elsewhere, 2)).toBeNull(); expect(look(elsewhere, 5)).toEqual({ kind: 'network', phones: true }); expect(changed).toHaveBeenCalledTimes(1);
    expect(look(state({}))).toBeNull(); expect(changed.mock.calls).toEqual([[{ kind: 'network', phones: true }], [null]]);
  });
  it('is not taken in by another account that passes the address on as well, until a paired device comes from there', () => {
    const { look, reach, changed } = watch(); look(state({})); const both = state({ host: 'desk.work.ts.net' }); expect(look(both, 3)).toEqual({ kind: 'network', phones: true }); expect(watch().look(both, 3)).toMatchObject({ kind: 'network' });
    // This computer itself, a stray header or none says nothing.
    for (const host of ['127.0.0.1:47821', undefined, 'not a host', '']) reach.heard(host, phone, [phone]); expect(reach.problem).not.toBeNull();
    reach.heard('desk.work.ts.net', phone, [phone]); expect(reach.problem).toBeNull(); expect(changed).toHaveBeenLastCalledWith(null); expect(look(both, 5)).toBeNull(); expect(watch().look(both, 5)).toBeNull(); expect(look(state({}), 3)).toMatchObject({ kind: 'network' });
  });
  it('takes a linked computer’s word only while no phone is paired: it follows to another network by itself, a phone does not', () => {
    const computer = { ...phone, kind: 'computer' as const }; const both = state({ host: 'desk.work.ts.net' }); const { look, reach } = watch(); look(state({}), 1, [phone, computer]);
    reach.heard('desk.work.ts.net', computer, [phone, computer]); expect(look(both, 3, [phone, computer])).toEqual({ kind: 'network', phones: true });
    // Its next request does not take the word away, and back on the phone's network nothing is said.
    reach.heard('desk.work.ts.net', computer, [phone, computer]); expect(reach.problem).not.toBeNull(); expect(look(state({}), 5, [phone, computer])).toBeNull();
    reach.heard('desk.work.ts.net', computer, [computer]); expect(look(both, 5, [computer])).toBeNull();
    // A phone paired before devices had a kind is a phone.
    reach.heard('desk.home.ts.net', { ...phone, kind: undefined }, [computer]); expect(look(both, 3, [phone, computer])).toMatchObject({ kind: 'network' });
  });
  it('tells Tailscale turned off from an address it no longer passes on', () => {
    const { look } = watch(); look(state({})); expect(look(state({ running: false, serving: false }), 3)).toEqual({ kind: 'off', phones: true }); expect(look(state({ serving: false }))).toEqual({ kind: 'address', phones: true });
    expect(look(state({ serving: false }), 1, [{ ...phone, kind: 'computer' }])).toEqual({ kind: 'address', phones: false });
  });
  it('waits out a short break, checks made close together, and answers that did not come', () => {
    const { look, changed } = watch(); look(state({})); look(elsewhere, 2); look(state({})); look(elsewhere, 2); expect(look(elsewhere, 2, [phone], true, 5000)).toBeNull();
    expect(look(state({ running: false, serving: false, unsure: true }), 9)).toBeNull(); expect(changed).not.toHaveBeenCalled();
    expect(look(elsewhere)).toMatchObject({ kind: 'network' }); expect(look(state({ running: false, serving: false, unsure: true }), 3)).toMatchObject({ kind: 'network' });
  });
  it('is quiet with phone access off, nothing paired, or a first set-up; a phone used under an earlier Trace counts', () => {
    const { look } = watch(); expect(look(elsewhere, 5, [fresh])).toBeNull(); expect(look(state({ installed: false, running: false, host: null, serving: false }), 5)).toBeNull();
    // The network was not kept then, so it is not named as another one.
    expect(look(elsewhere, 5)).toEqual({ kind: 'address', phones: true }); expect(look(elsewhere, 1, [phone], false)).toBeNull(); expect(look(elsewhere, 5, [])).toBeNull();
  });
});
