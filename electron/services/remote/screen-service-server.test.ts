import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureLocalScreenToken, linkedHere, LOCAL_FILE, protectLocalToken, ScreenService, serviceWanted, SHARE_FILE, START_FILE, startEnabled } from './screen-service-server';
import { openTraceScreen } from './screen-sharing';
import { POWERSHELL, windowsPowerShellEnv } from './screen-input';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
const until = async (check: () => boolean, what: string) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); if (!check()) throw new Error('Timed out waiting for ' + what); };
const COMPUTER = 'c'.repeat(43); const PHONE = 'p'.repeat(43);
const device = (name: string, token: string, kind: 'phone' | 'computer') => ({ id: crypto.randomUUID(), name, tokenHash: createHash('sha256').update(token).digest('hex'), createdAt: new Date().toISOString(), lastSeen: null, kind });

async function service(enabled = true, options: { open?: () => Promise<never | { source: unknown }>; openTimeout?: number; openTrace?: (from: string) => void | Promise<void> } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-service-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify([device('MacBook-Air-2.local', COMPUTER, 'computer'), device('Phone', PHONE, 'phone')]));
  fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled }));
  const viewers: (string | null)[] = []; let opened = 0; let stopped = 0;
  const screen = new ScreenService(root, () => 'Obsidian-Halo', {
    open: options.open as never ?? (async () => { opened++; return { source: { width: 320, height: 200, frame: async () => [] }, input: { pointer: () => {}, key: () => {}, clipboard: () => {}, close: () => {} }, stop: () => { stopped++; } }; }),
    viewing: (name) => viewers.push(name), ...(options.openTrace ? { openTrace: options.openTrace } : {}),
  }, options.openTimeout);
  const port = await screen.listen(0); cleanup.push(() => screen.close());
  return { root, screen, url: `http://127.0.0.1:${port}/`, viewers, counts: () => ({ opened, stopped }) };
}

describe('the Windows screen service', () => {
  it('limits its own key file to this Windows user and SYSTEM, by full paths, and does nothing elsewhere', () => {
    const calls: string[][] = []; const run = (file: string, args: string[]) => { calls.push([file, ...args]); return file.endsWith('whoami.exe') ? '"pc\\me","S-1-5-21-1-2-3-1001"\r\n' : ''; };
    protectLocalToken('/data', run, 'darwin'); expect(calls).toEqual([]);
    protectLocalToken('/data', run, 'win32');
    expect(calls[0][0]).toMatch(/^[A-Za-z]:\\.*\\System32\\whoami\.exe$/i); expect(calls[1][0]).toMatch(/^[A-Za-z]:\\.*\\System32\\icacls\.exe$/i);
    expect(calls[1].slice(1)).toEqual([path.join('/data', LOCAL_FILE), '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:F', '*S-1-5-18:F']);
  });
  it.skipIf(process.platform !== 'win32')('leaves only this user and SYSTEM able to read the key file it makes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-key-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const token = ensureLocalScreenToken(root); expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); expect(ensureLocalScreenToken(root)).toBe(token);
    const sid = /"(S-1-[0-9-]+)"/.exec(execFileSync(path.win32.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }))![1];
    // Without a PowerShell 7 module path (GitHub's runners start the tests from one), or Get-Acl cannot be loaded.
    const access = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `(Get-Acl -LiteralPath '${path.join(root, LOCAL_FILE)}').Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }`], { encoding: 'utf8', env: windowsPowerShellEnv() }).trim().split(/\r?\n/).sort();
    // Run as administrator (GitHub's runners: the built-in Administrator, elevated), the file also lists the Administrators
    // group, which can read every file anyway; as an ordinary user, only this user and SYSTEM.
    const elevated = /S-1-16-12288|S-1-16-16384/.test(execFileSync(path.win32.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'], { encoding: 'utf8' }));
    expect(access.filter((entry) => !(elevated && entry === 'S-1-5-32-544'))).toEqual([sid, 'S-1-5-18'].sort());
  });

  it('opens Trace for a linked computer, at most once while it starts, and for nobody else', async () => {
    // Told who asked (the name it was linked by), for the notice in Trace once it has started.
    let started = 0; const sharing = await service(true, { openTrace: (from) => { expect(from).toBe('MacBook-Air-2.local'); started++; } });
    const ask = (url: string, token: string, headers: Record<string, string> = {}) => fetch(url + 'api/screen/open-trace', { method: 'POST', headers: { Authorization: `Bearer ${token}`, ...headers } });
    expect((await ask(sharing.url, COMPUTER)).status).toBe(200); expect(started).toBe(1);
    // Asked again while it opens: answered, not started twice.
    expect((await ask(sharing.url, COMPUTER)).status).toBe(200); expect(started).toBe(1);
    // A phone's key, no key, a key it doesn't know, or Funnel: refused, and nothing started.
    expect((await ask(sharing.url, PHONE)).status).toBe(403); expect((await ask(sharing.url, '')).status).toBe(401); expect((await ask(sharing.url, 'x'.repeat(43))).status).toBe(401);
    expect((await ask(sharing.url, COMPUTER, { 'Tailscale-Funnel-Request': '?1' })).status).toBe(403); expect(started).toBe(1);
    // A start that fails says so and does not hold the next one back.
    let tries = 0; const failing = await service(true, { openTrace: async () => { tries++; if (tries === 1) throw new Error('spawn failed'); } });
    expect((await ask(failing.url, COMPUTER)).status).toBe(500); expect((await ask(failing.url, COMPUTER)).status).toBe(200); expect(tries).toBe(2);
    // Sharing the screen has nothing to do with it (after 1.63.1): with sharing off, Trace still starts.
    let other = 0; const unshared = await service(false, { openTrace: () => { other++; } });
    expect((await ask(unshared.url, COMPUTER)).status).toBe(200); expect(other).toBe(1);
    // Let my other computers start Trace here off: it says so, and starts nothing.
    const off = await service(true, { openTrace: () => { started++; } }); fs.writeFileSync(path.join(off.root, START_FILE), JSON.stringify({ enabled: false }));
    const refused = await ask(off.url, COMPUTER);
    expect(refused.status).toBe(403); expect((await refused.json() as { error: string }).error).toContain('Let my other computers start Trace here is off on Obsidian-Halo'); expect(started).toBe(1);
  });
  it('runs for either switch: sharing, or starting Trace with a computer linked here', async () => {
    const { root } = await service(false);
    expect(startEnabled(root)).toBe(true); expect(linkedHere(root)).toBe(true); expect(serviceWanted(root)).toBe(true);
    fs.writeFileSync(path.join(root, START_FILE), JSON.stringify({ enabled: false })); expect(serviceWanted(root)).toBe(false);
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true })); expect(serviceWanted(root)).toBe(true);
    // Only phones here: nothing could ask it to start Trace.
    fs.writeFileSync(path.join(root, START_FILE), JSON.stringify({ enabled: true })); fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: false }));
    fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify([device('Phone', PHONE, 'phone')])); expect(linkedHere(root)).toBe(false); expect(serviceWanted(root)).toBe(false);
  });
  it('on a Mac only starts Trace: a viewer is sent on to macOS Screen Sharing, and there is nothing to check', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-service-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify([device('Obsidian-Halo', COMPUTER, 'computer')]));
    let started = 0; const mac = new ScreenService(root, () => 'MacBook-Air-2', { viewing: () => {}, openTrace: () => { started++; } }); const port = await mac.listen(0); cleanup.push(() => mac.close());
    const url = `http://127.0.0.1:${port}/`;
    // Not a refusal (Refused), so the viewer falls back to the Mac's own screen sharing.
    await expect(openTraceScreen('MacBook-Air-2', url, COMPUTER)).rejects.toThrow(/^No screen service \(404\)/);
    const local = JSON.parse(fs.readFileSync(path.join(root, LOCAL_FILE), 'utf8')).token as string;
    expect((await fetch(url + 'check', { method: 'POST', headers: { Authorization: `Bearer ${local}` } })).status).toBe(404);
    expect((await fetch(url + 'api/screen/open-trace', { method: 'POST', headers: { Authorization: `Bearer ${COMPUTER}` } })).status).toBe(200); expect(started).toBe(1);
    expect(await (await fetch(url + 'health')).json()).toEqual({ ok: true });
  });
  it('tells Trace, and only Trace, whether the screen can be captured, without showing anyone as watching', async () => {
    const working = await service(); const local = JSON.parse(fs.readFileSync(path.join(working.root, 'screen-service-local.json'), 'utf8')).token as string;
    const check = (url: string, token: string) => fetch(url + 'check', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    const ok = await check(working.url, local); expect(ok.status).toBe(200); expect(await ok.json()).toEqual({ ok: true });
    // The capture was started and stopped again, and nobody was named by the clock.
    await until(() => working.counts().stopped === 1, 'the check\'s capture to stop'); expect(working.counts()).toEqual({ opened: 1, stopped: 1 }); expect(working.viewers).toEqual([]);
    // A linked computer's key, a phone's, or none: this is not theirs to ask.
    for (const token of [COMPUTER, PHONE, '']) expect((await check(working.url, token)).status).toBe(401);
    expect(working.counts().opened).toBe(1);
    // A service that runs but cannot capture says why.
    const broken = await service(true, { open: async () => { throw new Error('Could not start video source'); } });
    const brokenToken = JSON.parse(fs.readFileSync(path.join(broken.root, 'screen-service-local.json'), 'utf8')).token as string;
    expect(await (await check(broken.url, brokenToken)).json()).toEqual({ ok: false, error: 'Could not start video source' });
  });

  it('lets a linked computer in with its link key, and speaks VNC from there', async () => {
    const { url, viewers } = await service();
    const { socket, head } = await openTraceScreen('Obsidian-Halo', url, COMPUTER); cleanup.push(() => { socket.destroy(); });
    let received = Buffer.from(head); socket.on('data', (data: Buffer) => { received = Buffer.concat([received, data]); });
    await until(() => received.length >= 12, 'the VNC greeting'); expect(received.toString('latin1', 0, 12)).toBe('RFB 003.008\n');
    await until(() => viewers.length > 0, 'the viewer'); expect(viewers.at(-1)).toBe('MacBook-Air-2.local');
  });

  it('shows the display the viewer asks for, and says how many there are', async () => {
    const asked: number[] = [];
    const open = async (display: number) => { asked.push(display); return { source: { width: 320, height: 200, frame: async () => [] }, input: { pointer: () => {}, key: () => {}, clipboard: () => {}, close: () => {} }, stop: () => {}, displays: 3, display: display > 3 ? 0 : display }; };
    const { url } = await service(true, { open: open as never });
    const one = await openTraceScreen('Obsidian-Halo', url, COMPUTER, undefined, 2); one.socket.destroy();
    expect(asked).toEqual([2]); expect(one).toMatchObject({ displays: 3, display: 2 });
    // A number that is gone (a display was unplugged) shows them all; no choice asks for all.
    const gone = await openTraceScreen('Obsidian-Halo', url, COMPUTER, undefined, 5); gone.socket.destroy(); expect(gone).toMatchObject({ displays: 3, display: 0 });
    const all = await openTraceScreen('Obsidian-Halo', url, COMPUTER); all.socket.destroy(); expect(asked).toEqual([2, 5, 0]); expect(all).toMatchObject({ displays: 3, display: 0 });
    // An older service (or one that cannot say) gives neither, and the viewer offers no choice.
    const older = await service(); const plain = await openTraceScreen('Obsidian-Halo', older.url, COMPUTER, undefined, 2); plain.socket.destroy();
    expect(plain.displays).toBeUndefined(); expect(plain.display).toBeUndefined();
  });

  it('refuses unknown keys, phones, and a switched-off share, saying why', async () => {
    const { url, root } = await service();
    await expect(openTraceScreen('Obsidian-Halo', url, 'x'.repeat(43))).rejects.toThrow(/no longer accepts this computer/);
    await expect(openTraceScreen('Obsidian-Halo', url, PHONE)).rejects.toThrow(/through Trace’s phone access/);
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: false }));
    await expect(openTraceScreen('Obsidian-Halo', url, COMPUTER)).rejects.toThrow(/Screen sharing is off on Obsidian-Halo/);
  });

  it('removing the computer in Trace locks it out at once', async () => {
    const { url, root } = await service();
    fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify([device('Phone', PHONE, 'phone')]));
    await expect(openTraceScreen('Obsidian-Halo', url, COMPUTER)).rejects.toThrow(/no longer accepts/);
  });

  it('ends an open session when the computer is removed in Trace, at the next check', async () => {
    const { url, root, screen, viewers } = await service();
    const open = await openTraceScreen('Obsidian-Halo', url, COMPUTER); cleanup.push(() => { open.socket.destroy(); });
    await until(() => viewers.length > 0, 'the viewer'); screen.recheck(); expect(screen.watching).toBe('MacBook-Air-2.local');
    fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify([device('Phone', PHONE, 'phone')]));
    screen.recheck(); expect(screen.watching).toBeNull(); await until(() => open.socket.destroyed || open.socket.readableEnded, 'the viewer to be disconnected');
  });

  it('has one viewer at a time, and stops capturing when it leaves', async () => {
    const { url, viewers, counts } = await service();
    const first = await openTraceScreen('Obsidian-Halo', url, COMPUTER);
    const second = await openTraceScreen('Obsidian-Halo', url, COMPUTER); cleanup.push(() => { second.socket.destroy(); });
    await until(() => first.socket.destroyed || first.socket.readableEnded, 'the first viewer to be replaced');
    await until(() => counts().opened === 2 && counts().stopped === 1, 'the first capture to stop');
    second.socket.destroy(); await until(() => counts().stopped === 2, 'the capture to stop'); expect(viewers.at(-1)).toBeNull();
  });

  it('tells the viewer when its capture does not start in time, and stops it should it start later', async () => {
    let start: (capture: unknown) => void = () => {}; let stopped = 0; let closed = 0;
    const open = () => new Promise<never>((resolve) => { start = resolve as never; });
    const { url, screen } = await service(true, { open: open as never, openTimeout: 50 });
    await expect(openTraceScreen('Obsidian-Halo', url, COMPUTER)).rejects.toThrow(/Obsidian-Halo could not capture its screen: it did not start in time/);
    expect(screen.watching).toBeNull();
    start({ source: { width: 1, height: 1, frame: async () => [] }, input: { pointer: () => {}, key: () => {}, clipboard: () => {}, close: () => { closed++; } }, stop: () => { stopped++; } });
    await until(() => stopped === 1 && closed === 1, 'the late capture to stop');
  });

  it('a service that takes the request but never answers is reported as such, not as missing', async () => {
    const http = await import('node:http');
    const server = http.createServer(); const sockets: import('node:stream').Duplex[] = [];
    server.on('upgrade', (_request, socket) => { sockets.push(socket); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }));
    const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/`;
    await expect(openTraceScreen('Obsidian-Halo', url, COMPUTER, 50)).rejects.toThrow(/Obsidian-Halo did not start sharing its screen in time/);
  });
});
