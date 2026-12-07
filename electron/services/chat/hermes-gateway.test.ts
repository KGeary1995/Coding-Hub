import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cancelHermesTurns, HermesTurnLedger, type GatewayConnection } from './hermes-gateway';

const hermes = { file: 'hermes', prefixArgs: [], extraEnv: {}, displayPath: 'hermes' };
const attached = JSON.stringify({ state: 'ready', url: 'ws://127.0.0.1:9119/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.secret'], ticket: 'secret' });
/** A gateway with these live sessions; records the calls, and whether the socket was closed. */
function gateway(rows: Record<string, unknown>[]) {
  const calls: [string, Record<string, unknown>][] = []; let closed = false;
  const connection: GatewayConnection = {
    rpc: async (method, params) => { calls.push([method, params]);
      if (method === 'session.list') return { sessions: rows };
      if (method === 'session.resume') { const row = rows.find((item) => item.session_id === params.session_id); return { running: row?.running === true, execution_generation: 7 }; }
      return { status: 'interrupted' }; },
    close: () => { closed = true; },
  };
  return { calls, closed: () => closed, open: async () => connection };
}
const roots: string[] = []; afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe('stopping Trace’s own turns in Hermes’ gateway (docs/hermes.md)', () => {
  it('stops only the running sessions Trace names, with their execution generation, and never another', async () => {
    const fake = gateway([{ session_id: 'local-mine', running: true }, { session_id: 'local-owners', running: true }, { session_id: 'local-idle', running: false }]);
    expect(await cancelHermesTurns(hermes, {}, ['local-mine', 'local-idle'], { attach: async () => attached, open: fake.open })).toEqual(['local-mine']);
    expect(fake.calls).toEqual([['session.list', { scope: 'live', limit: 200 }], ['session.resume', { session_id: 'local-mine', omit_messages: true }], ['session.interrupt', { session_id: 'local-mine', execution_generation: 7 }]]);
    expect(fake.closed()).toBe(true);
  });
  it('says nothing runs without a gateway, and that it cannot tell when the gateway is out of reach or too slow', async () => {
    const fake = gateway([{ session_id: 'local-mine', running: true }]);
    expect(await cancelHermesTurns(hermes, {}, ['local-mine'], { attach: async () => JSON.stringify({ state: 'absent', reason_code: 'no_runtime' }), open: fake.open })).toEqual([]);
    expect(await cancelHermesTurns(hermes, {}, [], { attach: async () => attached, open: fake.open })).toEqual([]);
    // An address that is not this computer is never dialled.
    expect(await cancelHermesTurns(hermes, {}, ['local-mine'], { attach: async () => attached.replace('127.0.0.1', 'example.com'), open: fake.open })).toBeNull();
    expect(fake.calls).toEqual([]);
    expect(await cancelHermesTurns(hermes, {}, ['x'], { attach: () => new Promise(() => {}), timeoutMs: 20 })).toBeNull();
    expect(await cancelHermesTurns(hermes, {}, ['x'], { attach: async () => attached, open: async () => { throw new Error('refused'); } })).toBeNull();
  });
  it('keeps the sessions with a turn under way on disk until each ends', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-hermes-')); roots.push(root); const file = path.join(root, 'hermes-turns.json');
    const ledger = new HermesTurnLedger(file); expect(ledger.list()).toEqual([]);
    ledger.started('local-a'); ledger.started('local-b'); ledger.started('local-a'); expect(new HermesTurnLedger(file).list()).toEqual(['local-a', 'local-b']);
    ledger.ended(['local-a']); expect(ledger.list()).toEqual(['local-b']); ledger.ended(['local-b']); expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, '["ok", 5, "bad id with spaces"]'); expect(ledger.list()).toEqual(['ok']);
  });
});
