import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeProfiles } from './claude-profiles';
import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import type { AccountEvent, AccountProvider } from '../../../shared/accounts';
import { AccountLoginManager } from './account-login-manager';
import { githubAuthentication, hermesProvider, hermesSignIn, hermesWarning, LOGIN_ARGUMENTS } from './account-connections';
class FakePty {
  pid = 99999999; data = (_value: string) => {}; exit = (_value: { exitCode: number }) => {};
  write = vi.fn(); resize = vi.fn(); kill = vi.fn(() => queueMicrotask(() => this.exit({ exitCode: 1 })));
  onData(listener: typeof this.data) { this.data = listener; return { dispose() {} }; }
  onExit(listener: typeof this.exit) { this.exit = listener; return { dispose() {} }; }
}
function discovery(provider: AccountProvider, installed = true) {
  return { connection: { provider, installed, executable: installed ? '/official-cli' : null, version: '2.0.0', state: 'not-authenticated' as const, message: installed ? 'Sign in.' : 'Install the CLI.', canLogin: installed, checkedAt: new Date().toISOString() }, executable: installed ? { file: '/official-cli', prefixArgs: [], extraEnv: {}, displayPath: '/official-cli' } : null };
}
function fixture(inspect = async (provider: AccountProvider) => discovery(provider)) {
  const pty = new FakePty(); const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => pty as unknown as IPty); const events: AccountEvent[] = []; const openGuide = vi.fn(async () => {});
  const manager = new AccountLoginManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, inspect, spawn, openGuide });
  return { manager, pty, spawn, events, openGuide };
}
describe('account setup independent of project sessions', () => {
  it('refuses a sign-in for an engine whose CLI is updating, and never asks for GitHub', async () => {
    const pty = new FakePty(); const spawn = vi.fn(() => pty as unknown as IPty); const asked: string[] = [];
    const manager = new AccountLoginManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, inspect: async (provider) => discovery(provider), spawn, openGuide: async () => {}, refuseUpdating: (engine) => { asked.push(engine); if (engine === 'claude') throw Object.assign(new Error('Claude Code is updating.'), { code: 'ENGINE_UPDATING' }); } });
    await expect(manager.execute(7, { action: 'login', provider: 'claude', cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'ENGINE_UPDATING' });
    expect(spawn).not.toHaveBeenCalled(); expect(manager.active).toBe(false);
    await manager.execute(7, { action: 'login', provider: 'github', cols: 80, rows: 24 }); expect(spawn).toHaveBeenCalledTimes(1); expect(asked).toEqual(['claude']);
  });
  it('starts only official login arguments, routes private input/output, and cancels without session storage', async () => {
    const { manager, pty, spawn, events } = fixture();
    const login = await manager.execute(7, { action: 'login', provider: 'claude', cols: 80, rows: 24 });
    expect(login && !Array.isArray(login) && 'runId' in login).toBe(true);
    const runId = (login as { runId: string }).runId;
    expect(spawn.mock.calls[0][1]).toEqual(LOGIN_ARGUMENTS.claude); expect(manager.active).toBe(true);
    // Closing and quitting count the sign-in process among those left running.
    expect(manager.processIds(7)).toEqual([pty.pid]); expect(manager.processIds()).toEqual([pty.pid]); expect(manager.processIds(8)).toEqual([]);
    pty.data('Private one-time login code');
    await manager.execute(7, { action: 'write', runId, data: 'confirm\r' }); expect(pty.write).toHaveBeenCalledWith('confirm\r');
    await expect(manager.execute(8, { action: 'write', runId, data: 'bad' })).rejects.toMatchObject({ code: 'STALE_LOGIN' });
    await expect(manager.execute(7, { action: 'login', provider: 'codex', cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'LOGIN_BUSY' });
    await manager.execute(7, { action: 'stop', runId }); expect(manager.active).toBe(false); expect(manager.processIds()).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(['started', 'data', 'exit']);
    await expect(manager.execute(7, { action: 'write', runId, data: 'bad' })).rejects.toMatchObject({ code: 'STALE_LOGIN' });
    await manager.close();
  });
  it('cancels pending discovery before spawning and refuses missing CLIs or untrusted request fields', async () => {
    let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
    const { manager, spawn } = fixture(async (provider) => { await gate; return discovery(provider); });
    const pending = manager.execute(7, { action: 'login', provider: 'github', cols: 80, rows: 24 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'LOGIN_CANCELLED' });
    await manager.execute(7, { action: 'stop' }); release(); await rejection; expect(spawn).not.toHaveBeenCalled();
    await expect(manager.execute(7, { action: 'login', provider: 'codex', command: 'arbitrary', cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'INVALID_ACCOUNT_REQUEST' });
    const missing = fixture(async (provider) => discovery(provider, false));
    await expect(missing.manager.execute(7, { action: 'login', provider: 'codex', cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'LOGIN_UNAVAILABLE' });
    expect(missing.spawn).not.toHaveBeenCalled(); await manager.close(); await missing.manager.close();
  });
  it('routes named login and authentication checks through one isolated directory and blocks reconnecting an active profile', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-login-profile-'));
    const profiles = new ClaudeProfiles(root); const profile = profiles.create('Work');
    const pty = new FakePty(); const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => pty as unknown as IPty);
    const inspect = vi.fn(async (provider: AccountProvider, _env?: Record<string, string>) => discovery(provider));
    let inUse = false;
    const manager = new AccountLoginManager(() => {}, { profiles, profileInUse: () => inUse, inspect, spawn, openGuide: async () => {}, stopDependencies: { platform: 'linux', signalGroup: () => {} } });
    try {
      const login = await manager.execute(7, { action: 'login', provider: 'claude', profileId: profile.id, cols: 80, rows: 24 });
      expect(login).toMatchObject({ profileId: profile.id });
      expect(spawn.mock.calls[0][2]).toMatchObject({ env: { CLAUDE_CONFIG_DIR: profiles.directory(profile.id) } });
      expect(inspect.mock.calls[0][1]?.CLAUDE_CONFIG_DIR).toBe(profiles.directory(profile.id));
      await manager.stopOwner(7);
      await manager.execute(7, { action: 'status', profileId: profile.id });
      expect(inspect.mock.calls.filter(([provider]) => provider === 'claude').at(-1)?.[1]?.CLAUDE_CONFIG_DIR).toBe(profiles.directory(profile.id));
      inUse = true;
      await expect(manager.execute(7, { action: 'login', provider: 'claude', profileId: profile.id, cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'PROFILE_BUSY' });
      await expect(manager.execute(7, { action: 'login', provider: 'codex', profileId: profile.id, cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'INVALID_ACCOUNT_REQUEST' });
    } finally { await manager.close(); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it.each([['codex', 'CODEX_HOME', 'login'], ['gemini', 'HOME', 'login'], ['hermes', 'HERMES_HOME', 'portal']] as const)('uses the %s profile for the sign-in terminal', async (provider, key, command) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-login-profile-'));
    const profiles = new ClaudeProfiles(root); const pty = new FakePty();
    const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => pty as unknown as IPty);
    const manager = new AccountLoginManager(() => {}, { profiles, hermes: async () => discovery('hermes').executable, inspect: async (name) => discovery(name), spawn, openGuide: async () => {}, stopDependencies: { platform: 'linux', signalGroup: () => {} } });
    try {
      const { id } = await manager.execute(7, { action: 'profile-create', provider, name: 'Work' }) as { id: string };
      await manager.execute(7, { action: 'login', provider, profileId: id, cols: 80, rows: 24 });
      expect(spawn.mock.calls[0][1]).toContain(command);
      expect(spawn.mock.calls[0][2]).toMatchObject({ env: { [key]: profiles.forProvider(provider).directory(id) } });
    } finally { await manager.close(); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('lists Gemini (agy) with the others, signs in by starting it plainly, and opens the install page Google gives (2026-12-13)', async () => {
    const { manager, spawn, openGuide } = fixture();
    expect(((await manager.execute(7, { action: 'status' })) as { provider: string }[]).map((item) => item.provider)).toEqual(['claude', 'codex', 'gemini', 'github']);
    await manager.execute(7, { action: 'login', provider: 'gemini', cols: 80, rows: 24 }); expect(spawn.mock.calls[0][1]).toEqual([]);
    await manager.close();
    const other = fixture(); await other.manager.execute(7, { action: 'install-guide', provider: 'gemini' }); expect(other.openGuide).toHaveBeenCalledWith('https://antigravity.google/docs/getting-started?tab=cli'); expect(openGuide).not.toHaveBeenCalled();
    await expect(other.manager.execute(7, { action: 'install-guide', provider: 'hermes' })).rejects.toMatchObject({ code: 'NO_INSTALL_GUIDE' });
    await other.manager.close();
  });
  it('keeps GitHub status redacted and opens only fixed official installation guides', async () => {
    expect(githubAuthentication('', 'Logged in to github.com account private-user (keyring)\nToken: private-token', 0)).toBe('authenticated');
    expect(githubAuthentication('', 'You are not logged into any GitHub hosts', 1)).toBe('not-authenticated');
    expect(githubAuthentication('', 'Logged in to github.com\nThe token is invalid', 1)).toBe('not-authenticated');
    expect(githubAuthentication('', 'Network unreachable', 1)).toBe('unknown');
    const { manager, openGuide } = fixture(); await manager.execute(7, { action: 'install-guide', provider: 'github' }); expect(openGuide).toHaveBeenCalledWith('https://cli.github.com/');
    await expect(manager.execute(7, { action: 'install-guide', provider: 'github', url: 'file:///private' })).rejects.toMatchObject({ code: 'INVALID_ACCOUNT_REQUEST' }); await manager.close();
  });
});

it('keeps login cleanup reliable when native event delivery fails',async()=>{
 const pty=new FakePty(), failures=vi.fn();const manager=new AccountLoginManager(()=>{throw new Error('Renderer disappeared');},{inspect:async provider=>discovery(provider),spawn:()=>pty as unknown as IPty,openGuide:async()=>{},onEventError:failures,stopDependencies:{platform:'linux',signalGroup:()=>{}}});
 try{await expect(manager.execute(7,{action:'login',provider:'claude',cols:80,rows:24})).resolves.toMatchObject({provider:'claude'});expect(()=>pty.data('Private login output')).not.toThrow();await manager.stopOwner(7);expect(manager.active).toBe(false);expect(failures).toHaveBeenCalled();}finally{await manager.close();}
});

describe('GitHub multi-account status', () => {
  it('judges the active account and ignores a stale inactive one', () => {
    const output = 'github.com\n  ✓ Logged in to github.com account alice (keyring)\n  - Active account: true\n  - Git operations protocol: https\n  X Failed to log in to github.com account old (keyring)\n  - Active account: false\n  - The token in keyring is invalid.\n';
    expect(githubAuthentication(output, '', 1)).toBe('authenticated'); expect(githubAuthentication(output, '', 0)).toBe('authenticated');
    expect(githubAuthentication('', 'github.com\n  X Failed to log in to github.com account alice (keyring)\n  - Active account: true\n', 1)).toBe('not-authenticated');
  });
});

describe('engines switched off, and Hermes Agent', () => {
  it('neither checks nor lists an engine switched off in Settings → Agents', async () => {
    const inspect = vi.fn(async (provider: AccountProvider) => discovery(provider));
    const manager = new AccountLoginManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, inspect, spawn: vi.fn(), openGuide: async () => {}, engines: () => ({ claude: true, codex: false, gemini: false }) });
    expect(((await manager.execute(7, { action: 'status' })) as { provider: string }[]).map((item) => item.provider)).toEqual(['claude', 'github']);
    expect(inspect.mock.calls.map(([provider]) => provider)).toEqual(['claude', 'github']);
    await manager.close();
  });
  it('runs Hermes only once its agent is added and turned on here, and lists it only where it is installed', async () => {
    let added = false; let installed = true; const inspect = vi.fn(async (provider: AccountProvider, _env?: Record<string, string>, _program?: unknown) => discovery(provider, provider !== 'hermes' || installed));
    // The program the person confirmed for the agent (as plan limits use), not whichever hermes PATH finds first.
    const confirmed = { file: '/opt/hermes/bin/hermes', prefixArgs: [], extraEnv: {}, displayPath: '/opt/hermes/bin/hermes' };
    const manager = new AccountLoginManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, inspect, spawn: vi.fn(), openGuide: async () => {}, hermes: async () => added ? confirmed : null });
    const listed = async () => ((await manager.execute(7, { action: 'status' })) as { provider: string }[]).map((item) => item.provider);
    expect(await listed()).toEqual(['claude', 'codex', 'gemini', 'github']); expect(inspect.mock.calls.some(([provider]) => provider === 'hermes')).toBe(false);
    added = true; expect(await listed()).toEqual(['claude', 'codex', 'gemini', 'github', 'hermes']);
    expect(inspect.mock.calls.find(([provider]) => provider === 'hermes')?.[2]).toBe(confirmed);
    installed = false; expect(await listed()).toEqual(['claude', 'codex', 'gemini', 'github']);
    await manager.close();
  });
  it('signs in to Hermes with hermes portal', async () => {
    const { manager, spawn } = fixture(); expect(LOGIN_ARGUMENTS.hermes).toEqual(['portal']);
    await manager.execute(7, { action: 'login', provider: 'hermes', cols: 80, rows: 24 }); expect(spawn.mock.calls[0][1]).toEqual(['portal']);
    await manager.close();
  });
  it('reads Hermes’ sign-in from the three lines of hermes status that carry no secret', () => {
    // As Hermes Agent 0.23.6 printed it (2026-12-06).
    const status = '┌──┐\n│  ☤ Hermes Agent Status  │\n└──┘\n\n  Model:        anthropic/claude-opus-4.6\n  Provider:     AWS Bedrock\n  Providers:    Nous Portal, AWS Bedrock, Anthropic\n  Gateway:      ✓ running\n  Platforms:    none configured\n  Jobs:         0\n';
    expect(hermesSignIn(status)).toEqual({ state: 'authenticated', message: 'Hermes is signed in to Nous Portal, AWS Bedrock, Anthropic. It uses anthropic/claude-opus-4.6 through AWS Bedrock; change it with hermes model.' });
    expect(hermesSignIn('  Model:        (not set)\n  Platforms:    none configured\n')).toMatchObject({ state: 'unknown', message: expect.stringContaining('hermes portal') });
  });
  it('says what hermes status --full reports wrong with the sign-in: Nous Portal credits, and a model run through Bedrock', () => {
    // The entitlement line as Hermes Agent 0.23.6 words it (nous_account.py), under its Nous Tool Gateway section.
    const full = '◆ Environment\n  Model:        anthropic/claude-opus-4.6\n  Provider:     AWS Bedrock\n\n◆ Nous Tool Gateway\n  Your Nous Portal account has no usable paid credits, so managed web, image, TTS, STT, browser, and Modal tools is unavailable. Add credits or update billing at https://portal.nousresearch.com/billing.\n';
    const warning = hermesWarning(full)!;
    expect(warning).toMatch(/^Hermes says: Your Nous Portal account has no usable paid credits, so managed web/); expect(warning).toMatch(/runs through AWS Bedrock\. If its chats fail asking for pip install "botocore\[crt\]"/);
    expect(hermesProvider(full)).toBe('AWS Bedrock');
    expect(hermesWarning('  Provider:     Nous Portal\n  Nous Portal   ✓ managed tools available\n')).toBeNull();
  });
});
