import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeProfiles } from './claude-profiles';
import { engineConfigSchema } from '../../../shared/schemas';
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
function fixture() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-profiles-')); roots.push(root); return { root, store: new ClaudeProfiles(root) }; }
describe('isolated local Claude profiles', () => {
  it('persists stable profile IDs and labels without touching existing credentials', () => {
    const { store, root } = fixture();
    const legacy = path.join(root, 'legacy'); fs.mkdirSync(legacy); fs.writeFileSync(path.join(legacy, '.credentials.json'), 'private-default');
    const personal = store.create('Personal'); const work = store.create('Work');
    expect(store.directory(personal.id)).not.toBe(store.directory(work.id));
    expect(fs.readdirSync(store.directory(personal.id))).toEqual([]);
    expect(new ClaudeProfiles(root).list()).toEqual([personal, work]);
    store.rename(personal.id, 'Home'); expect(store.list()[0]).toMatchObject({ id: personal.id, name: 'Home' });
    expect(fs.readFileSync(path.join(legacy, '.credentials.json'), 'utf8')).toBe('private-default');
    expect(fs.readFileSync(path.join(root, 'claude-profiles/profiles.json'), 'utf8')).not.toContain('private-default');
    if (process.platform !== 'win32') expect(fs.statSync(store.directory(work.id)).mode & 0o777).toBe(0o700);
  });
  it('keeps the default sign-in folder but drops inherited keys, and isolates named sessions, without mutating the host', () => {
    const { store } = fixture(); const profile = store.create('Work');
    const base = { PATH: '/bin', TOOL_FLAG: 'keep', CLAUDE_CONFIG_DIR: '/legacy', ANTHROPIC_API_KEY: 'secret', anthropic_auth_token: 'secret', CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: '9', CLAUDE_CODE_USE_BEDROCK: '1' };
    // An exported key or token would quietly pick the account; the chosen folder and provider stay.
    expect(store.environment(base)).toEqual({ PATH: '/bin', TOOL_FLAG: 'keep', CLAUDE_CONFIG_DIR: '/legacy', CLAUDE_CODE_USE_BEDROCK: '1' });
    const isolated = store.environment(base, profile.id);
    expect(isolated).toEqual({ PATH: '/bin', TOOL_FLAG: 'keep', CLAUDE_CONFIG_DIR: store.directory(profile.id) });
    expect(base.ANTHROPIC_API_KEY).toBe('secret');
    expect(() => store.environment(base, '../escape')).toThrow('unavailable');
    expect(() => store.environment(base, '11111111-1111-4111-8111-111111111111')).toThrow('unavailable');
  });
  it('preserves invalid registries and rejects duplicate labels and redirected configuration paths', () => {
    const { store, root } = fixture(); const profile = store.create('Work');
    expect(() => store.create(' work ')).toThrow('unique'); expect(() => store.create('')).toThrow('name');
    if (process.platform !== 'win32') {
      const directory = store.directory(profile.id); fs.rmdirSync(directory); fs.symlinkSync(root, directory, 'dir');
      expect(() => store.directory(profile.id)).toThrow('link');
    }
    const file = path.join(root, 'claude-profiles/profiles.json'); fs.writeFileSync(file, '{corrupt');
    expect(() => store.create('Another')).toThrow('preserved'); expect(fs.readFileSync(file, 'utf8')).toBe('{corrupt');
  });
  it('stores account selection on agent settings and validates profile IDs', () => {
    const config = { engine: 'claude', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } };
    const id = '11111111-1111-4111-8111-111111111111';
    expect(engineConfigSchema.parse({ ...config, accountProfileId: id })).toHaveProperty('accountProfileId', id);
    expect(engineConfigSchema.safeParse({ ...config, accountProfileId: '/tmp/private' }).success).toBe(false);
    expect(engineConfigSchema.safeParse({ engine: 'codex', model: '', reasoningEffort: null, accountProfileId: id }).success).toBe(true);
    expect(engineConfigSchema.safeParse({ engine: 'gemini', model: '', accountProfileId: id }).success).toBe(true);
  });
});

describe('which account each Claude sign-in is', () => {
  it('names the default sign-in after the profile signed in to the same account, and reads nothing but who it is', () => {
    const { root } = fixture(); const home = path.join(root, 'home'); fs.mkdirSync(home);
    const store = new ClaudeProfiles(root, home, null); const personal = store.create('Personal'); const work = store.create('Work');
    const account = (file: string, email: string, organization: string) => fs.writeFileSync(file, JSON.stringify({ oauthAccount: { emailAddress: email, organizationName: organization, accountUuid: 'private-id' }, projects: {} }));
    // Not signed in anywhere yet: profiles keep their names, the default sign-in has none.
    expect(store.labels()).toEqual({ default: null, profiles: { [personal.id]: { name: 'Personal', tone: 0 }, [work.id]: { name: 'Work', tone: 1 } } });
    account(path.join(store.directory(personal.id), '.claude.json'), 'me@example.com', 'Mine');
    account(path.join(store.directory(work.id), '.claude.json'), 'me@company.example', 'Company');
    account(path.join(home, '.claude.json'), 'ME@example.com', 'Mine');
    expect(store.labels().default).toEqual({ name: 'Personal', tone: 0 });
    // Another account than any profile's: shown by its email, in a colour of its own.
    account(path.join(home, '.claude.json'), 'other@example.com', 'Other');
    expect(store.labels().default).toEqual({ name: 'other@example.com', tone: 2 });
    // CLAUDE_CONFIG_DIR moves the default sign-in's settings into that folder.
    const moved = path.join(root, 'moved'); fs.mkdirSync(moved); account(path.join(moved, '.claude.json'), 'me@company.example', 'Company');
    expect(new ClaudeProfiles(root, home, moved).labels().default).toEqual({ name: 'Work', tone: 1 });
    // Unreadable settings give no name rather than an error.
    fs.writeFileSync(path.join(home, '.claude.json'), '{not json'); expect(store.labels().default).toBeNull();
    expect(JSON.stringify(store.labels())).not.toContain('private-id');
    // Two profiles on different accounts: nothing to warn about. Work signed in to Personal's account: both are named.
    expect(store.labels().sameAccount).toBeUndefined();
    account(path.join(store.directory(work.id), '.claude.json'), 'Me@example.com', 'Mine');
    expect(store.labels().sameAccount).toEqual([{ email: 'me@example.com', organization: 'Mine', names: ['Personal', 'Work'] }]);
    // The same email in another organization is another account, with limits of its own: nothing to warn about, and the
    // default sign-in is not named after a profile in another organization.
    account(path.join(store.directory(work.id), '.claude.json'), 'me@example.com', 'Team');
    expect(store.labels().sameAccount).toBeUndefined();
    account(path.join(home, '.claude.json'), 'me@example.com', 'Team'); expect(store.labels().default).toEqual({ name: 'Work', tone: 1 });
    account(path.join(home, '.claude.json'), 'me@example.com', 'Elsewhere'); expect(store.labels().default).toEqual({ name: 'me@example.com', tone: 2 });
  });
});

it('separates ten profiles per provider from each other and inherited login overrides', () => {
  const { store, root } = fixture(); const folders = new Set<string>();
  for (const provider of ['claude', 'codex', 'gemini', 'hermes'] as const) {
    const registry = store.forProvider(provider);
    for (let i = 0; i < 10; i++) {
      const { id } = registry.create('Work ' + i); const home = registry.directory(id);
      expect(store.owner(id).provider).toBe(provider);
      const env = registry.environment({ PATH: 'example', Anthropic_Api_Key: 'inherited', OpEnAi_API_KEY: 'inherited', Google_Application_Credentials: 'inherited', HERMES_HOME: 'inherited', CODEX_HOME: 'inherited' }, id);
      expect(env.PATH).toBe('example'); expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env[{ claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', gemini: 'HOME', hermes: 'HERMES_HOME' }[provider]]).toBe(home);
      if (provider === 'gemini') expect(env).toMatchObject({ USERPROFILE: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', AGY_ENABLE_SHARED_SERVER: 'false' });
      if (provider !== 'claude') { expect(Object.values(env)).not.toContain('inherited'); expect(() => store.directory(id)).toThrow(); }
      folders.add(home);
    }
    expect(() => registry.create('Too many')).toThrow(/ten/);
  }
  expect(folders.size).toBe(40); expect(new ClaudeProfiles(root).all()).toHaveLength(40);
});
