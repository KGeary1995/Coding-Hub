import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cancelHermesTurns, HermesTurnLedger, onGatewayUp, openGateway, readAttach, watchHermesSession, type GatewayConnection, type GatewayEventListener } from './hermes-gateway';
import { ATTACH, DESCRIBE, SESSION_USAGE } from './fixtures/hermes-gateway-0.23.6';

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

describe('watching a Hermes chat’s session in its gateway (docs/hermes.md, Gateway viewer)', () => {
  it('reads attach’s answer: on this computer only, and whether the gateway runs older code than the program', () => {
    expect(readAttach(JSON.stringify(ATTACH))).toEqual({ url: ATTACH.url, protocols: ATTACH.protocols, stale: false });
    expect(readAttach(JSON.stringify({ ...ATTACH, client_code_sha: 'b'.repeat(40) }))).toMatchObject({ stale: true });
    expect(readAttach(JSON.stringify({ state: 'absent' }))).toEqual({ absent: true });
    expect(readAttach(JSON.stringify({ ...ATTACH, url: 'ws://192.168.1.5:56546/api/ws' }))).toBeNull(); expect(readAttach('not json')).toBeNull();
  });
  it('reads what the gateway offers, and gives up on one without runtime.describe', async () => {
    const open = async () => ({ rpc: async () => DESCRIBE, close: () => {} });
    const opened = await openGateway(hermes, {}, { attach: async () => JSON.stringify(ATTACH), open });
    expect(opened !== 'absent' && opened?.offer).toEqual({ capabilities: DESCRIBE.capabilities, sources: DESCRIBE.session_create.sources, parameters: DESCRIBE.session_create.parameters, stale: false });
    let closed = false;
    expect(await openGateway(hermes, {}, { attach: async () => JSON.stringify(ATTACH), open: async () => ({ rpc: async () => { throw new Error('Method not found'); }, close: () => { closed = true; } }) })).toBeNull(); expect(closed).toBe(true);
  });
  it('resumes the session as a second viewer, passes on only its events, its counters and staleness, and detaches on close', async () => {
    const calls: [string, Record<string, unknown>][] = []; let listener: GatewayEventListener | undefined; let closed = false;
    const open = async (_url: string, _protocols: string[], onEvent?: GatewayEventListener) => { listener = onEvent; return { rpc: async (method: string, params: Record<string, unknown>) => { calls.push([method, params]); return method === 'runtime.describe' ? DESCRIBE : method === 'session.resume' ? { subscription_id: 'sub-1', running: false } : method === 'session.stats' ? { input_tokens: 5 } : {}; }, close: () => { closed = true; } } satisfies GatewayConnection; };
    const seen: [string, Record<string, unknown>][] = [];
    const watch = watchHermesSession(hermes, {}, 'local-mine', (type, payload) => seen.push([type, payload]), { attach: async () => JSON.stringify({ ...ATTACH, client_code_sha: 'c'.repeat(40) }), open });
    await new Promise((resolve) => setTimeout(resolve, 10));
    listener!('session.usage', 'local-mine', SESSION_USAGE); listener!('session.usage', 'local-other', SESSION_USAGE);
    expect(seen).toEqual([['trace.stale', {}], ['trace.stats', { input_tokens: 5 }], ['session.usage', SESSION_USAGE]]);
    expect(calls.map(([method]) => method)).toEqual(['runtime.describe', 'session.resume', 'session.stats']); expect(calls[1][1]).toEqual({ session_id: 'local-mine', omit_messages: true });
    watch.close(); await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.at(-1)).toEqual(['session.detach', { session_id: 'local-mine', subscription_id: 'sub-1' }]); expect(closed).toBe(true);
    listener!('session.usage', 'local-mine', SESSION_USAGE); expect(seen).toHaveLength(3);
  });
  it('closed before it attached, it detaches as soon as it has', async () => {
    const calls: string[] = []; let closed = false; let attach!: (value: string) => void;
    const watch = watchHermesSession(hermes, {}, 'local-mine', () => {}, { attach: () => new Promise((resolve) => { attach = resolve; }), open: async () => ({ rpc: async (method: string) => { calls.push(method); return method === 'runtime.describe' ? DESCRIBE : {}; }, close: () => { closed = true; } }) });
    watch.close(); attach(JSON.stringify(ATTACH)); await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual(['runtime.describe']); expect(closed).toBe(true);
  });
});

describe('reading Nous Portal’s plan once a chat’s gateway is up (main.ts watchHermes)', () => {
  it('tells once, at the first stats, and passes every event on in order', () => {
    const seen: string[] = []; let ups = 0;
    const relay = onGatewayUp((type) => seen.push(type), () => { ups++; seen.push('up'); });
    relay('message.delta', {}); expect(ups).toBe(0);
    relay('trace.stats', {}); relay('trace.stats', {}); relay('message.complete', {});
    expect(ups).toBe(1); expect(seen).toEqual(['message.delta', 'up', 'trace.stats', 'trace.stats', 'message.complete']);
  });
});

describe('the gateway connection itself', () => {
  it('passes session events on and never answers the gateway’s own requests (another viewer’s to answer)', async () => {
    const sent: string[] = []; const sockets: FakeSocket[] = [];
    class FakeSocket { onopen?: () => void; onmessage?: (message: { data: string }) => void; onerror?: () => void; onclose?: () => void; constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); } send(data: string) { sent.push(data); } close() {} }
    const original = globalThis.WebSocket; (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
    try {
      const events: [string, string][] = [];
      const opened = openGateway(hermes, {}, { attach: async () => JSON.stringify(ATTACH) }, (type, id) => events.push([type, id]));
      await new Promise((resolve) => setTimeout(resolve, 0)); const socket = sockets[0];
      socket.onmessage!({ data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'subagent.start', session_id: 'local-mine', payload: { goal: 'x' } } }) });
      socket.onmessage!({ data: JSON.stringify({ jsonrpc: '2.0', id: 'srq-1', method: 'clarify', params: { session_id: 'local-mine' } }) });
      socket.onmessage!({ data: JSON.stringify({ jsonrpc: '2.0', id: 1, result: DESCRIBE }) });
      expect(await opened).not.toBeNull(); expect(events).toEqual([['subagent.start', 'local-mine']]);
      // Only Trace's own request went out: the clarify got no answer from it.
      expect(sent.map((line) => JSON.parse(line).method)).toEqual(['runtime.describe']);
    } finally { (globalThis as { WebSocket: unknown }).WebSocket = original; }
  });
});
