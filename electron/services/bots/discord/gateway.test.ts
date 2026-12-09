import { afterEach, describe, expect, it } from 'vitest';
import { DISCORD_INTENTS } from '../../../../shared/bot-discord';
import { backoffMs, DiscordGateway, OP, type GatewayHost } from './gateway';
import { FakeDiscord } from './discord.fixture';

const TOKEN = 'MTA5ODc2NTQzMjEwOTg3NjU0MzIx' + '.GaBcDe.' + 'abcdefghijklmnopqrstuvwxyz0123456789AB';
const until = async (check: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 10)); } };
let fake: FakeDiscord | null = null; let gateway: DiscordGateway | null = null;
afterEach(async () => { gateway?.stop(); gateway = null; await fake?.close(); fake = null; });

async function setup(change: Partial<GatewayHost> = {}, token = TOKEN) {
  fake = new FakeDiscord(TOKEN); await fake.listen(); fake.heartbeatInterval = 60;
  const events: string[] = []; const states: string[] = []; const fatal: { code: number; message: string }[] = []; let identified = 0;
  const host: GatewayHost = { token: () => token, intents: DISCORD_INTENTS, url: () => fake!.url, dispatch: (event) => events.push(event), state: (state) => states.push(state), fatal: (code, message) => fatal.push({ code, message }), identify: () => { identified++; return null; }, ...change };
  gateway = new DiscordGateway(host, { random: () => 0.5, backoff: () => 20, invalidWait: () => 20 });
  return { events, states, fatal, identified: () => identified };
}

describe('Discord Gateway', () => {
  it('identifies with the four intents after Hello, heartbeats with the last sequence, and is ready', async () => {
    const seen = await setup(); gateway!.start();
    await until(() => seen.events.includes('READY'));
    const identify = fake!.last.received.find((payload) => payload.op === OP.IDENTIFY)!; const d = identify.d as { token: string; intents: number; properties: Record<string, string> };
    expect(d.intents).toBe(37377); expect(d.token).toBe(TOKEN); expect(d.properties.browser).toBe('Trace'); expect(seen.identified()).toBe(1);
    expect(fake!.last.url).toBe('/?v=10&encoding=json');
    await until(() => fake!.last.received.some((payload) => payload.op === OP.HEARTBEAT));
    expect(fake!.last.received.find((payload) => payload.op === OP.HEARTBEAT)!.d).toBe(1);
    expect(seen.states).toContain('ready');
  });

  it('waits a random part of the interval before its first heartbeat (jitter)', async () => {
    fake = new FakeDiscord(TOKEN); await fake.listen(); fake.heartbeatInterval = 400;
    gateway = new DiscordGateway({ token: () => TOKEN, intents: DISCORD_INTENTS, url: () => fake!.url, dispatch: () => {}, state: () => {}, fatal: () => {}, identify: () => null }, { random: () => 0.25 });
    const started = Date.now(); gateway.start();
    await until(() => Boolean(fake!.connections[0]?.received.some((payload) => payload.op === OP.HEARTBEAT)));
    const took = Date.now() - started; expect(took).toBeGreaterThanOrEqual(80); expect(took).toBeLessThan(380);
  });

  it('a heartbeat not acknowledged is a dead connection: closed and resumed at resume_gateway_url, never two at once', async () => {
    const seen = await setup(); gateway!.start(); await until(() => seen.events.includes('READY'));
    fake!.ackHeartbeats = false;
    await until(() => fake!.connections.length === 2 && fake!.connections[1].received.some((payload) => payload.op === OP.RESUME));
    const resume = fake!.connections[1].received.find((payload) => payload.op === OP.RESUME)!.d as { session_id: string; seq: number };
    expect(fake!.connections[1].url).toBe('/resume/?v=10&encoding=json'); expect(typeof resume.session_id).toBe('string'); expect(resume.seq).toBeGreaterThanOrEqual(1);
    await until(() => seen.events.includes('RESUMED')); expect(seen.identified()).toBe(1);
    await until(() => fake!.connections[0].closed); expect(fake!.live.length).toBe(1);
  });

  it('Reconnect (op 7) resumes; Invalid Session false identifies afresh, true resumes', async () => {
    const seen = await setup(); gateway!.start(); await until(() => seen.events.includes('READY'));
    fake!.last.send({ op: OP.RECONNECT }); await until(() => seen.events.includes('RESUMED')); expect(seen.identified()).toBe(1);
    fake!.last.send({ op: OP.INVALID_SESSION, d: true }); await until(() => seen.events.filter((event) => event === 'RESUMED').length === 2); expect(seen.identified()).toBe(1);
    fake!.last.send({ op: OP.INVALID_SESSION, d: false }); await until(() => seen.events.filter((event) => event === 'READY').length === 2); expect(seen.identified()).toBe(2);
    expect(fake!.live.length).toBe(1);
  });

  it('answers Discord’s heartbeat request (op 1) at once', async () => {
    const seen = await setup(); fake!.heartbeatInterval = 60_000; gateway!.start(); await until(() => seen.events.includes('READY'));
    fake!.last.send({ op: OP.HEARTBEAT }); await until(() => fake!.last.received.some((payload) => payload.op === OP.HEARTBEAT));
  });

  it('stops on 4004 (bad token) and 4014 (Message Content Intent off), saying what to do', async () => {
    const bad = await setup({}, 'MTA5' + 'x'.repeat(24) + '.AAAAAA.' + 'y'.repeat(30)); gateway!.start();
    await until(() => bad.fatal.length === 1); expect(bad.fatal[0].code).toBe(4004); expect(bad.fatal[0].message).toMatch(/Replace it/); expect(gateway!.running).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100)); expect(fake!.connections.length).toBe(1);
    gateway!.stop(); await fake!.close();
    const intent = await setup(); fake!.identifyClose = 4014; gateway!.start();
    await until(() => intent.fatal.length === 1); expect(intent.fatal[0].code).toBe(4014); expect(intent.fatal[0].message).toMatch(/Message Content Intent/);
  });

  it('reconnects after another close with a backoff, and identifies afresh after 4009', async () => {
    const seen = await setup(); gateway!.start(); await until(() => seen.events.includes('READY'));
    fake!.last.close(4000); await until(() => seen.events.includes('RESUMED')); expect(seen.identified()).toBe(1); expect(seen.states).toContain('away');
    fake!.last.close(4009); await until(() => seen.events.filter((event) => event === 'READY').length === 2); expect(seen.identified()).toBe(2);
  });

  it('does not identify past the day’s limit', async () => {
    const seen = await setup({ identify: () => 'Trace started 100 Discord sessions today.' }); gateway!.start();
    await until(() => seen.fatal.length === 1); expect(seen.fatal[0].message).toMatch(/100 Discord sessions/); expect(fake!.last.received.some((payload) => payload.op === OP.IDENTIFY)).toBe(false);
  });

  it('stop closes with 1000 and does not come back', async () => {
    const seen = await setup(); gateway!.start(); await until(() => seen.events.includes('READY'));
    gateway!.stop(); await until(() => fake!.last.closed); await new Promise((resolve) => setTimeout(resolve, 100)); expect(fake!.connections.length).toBe(1);
  });

  it('backs off exponentially up to 5 minutes, with jitter', () => {
    expect(backoffMs(0, () => 1)).toBe(1000); expect(backoffMs(3, () => 1)).toBe(8000); expect(backoffMs(3, () => 0)).toBe(4000); expect(backoffMs(20, () => 1)).toBe(300_000);
  });
});
