import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PROFILE_PROVIDERS, type ProfileProvider } from '../../../shared/accounts';
import type { AccountLabel, AccountLabels, ClaudeAccountProfile } from '../../../shared/accounts';
import { HubError } from './engine-adapter';

const profileSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(60), createdAt: z.iso.datetime() }).strict();
const registrySchema = z.object({ version: z.literal(1), profiles: z.array(profileSchema).max(10) }).strict();
const nameSchema = profileSchema.shape.name;
/**
 * Keys and login tokens. Inherited from wherever Trace was started (a shell with a work token or API key exported),
 * they would make the default sign-in quietly run as that account, so every run drops them. The folder
 * (CLAUDE_CONFIG_DIR) and provider settings are a deliberate choice and stay for the default sign-in.
 */
const credentials = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR']);
const authOverrides = new Set([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_REMOTE', 'ANTHROPIC_BASE_URL',
]);

/** One Claude account: its email in its organization, without case. */
const accountKey = (identity: { email: string; organization: string | null }) => `${identity.email.toLowerCase()}\n${(identity.organization ?? '').toLowerCase()}`;
/** Stores labels only. The official CLI owns credentials; they are never read here. */
export class ClaudeProfiles {
  private readonly root: string;
  private readonly file: string;
  /** The default sign-in's folder: CLAUDE_CONFIG_DIR when set, otherwise Claude Code's settings sit in the home folder. */
  constructor(private readonly storageRoot: string, private readonly home = os.homedir(), private readonly defaultDirectory: string | null = process.env.CLAUDE_CONFIG_DIR ?? null, readonly provider: ProfileProvider = 'claude') {
    if (!PROFILE_PROVIDERS.includes(provider)) throw new HubError('PROFILE_NOT_FOUND', 'Choose an account provider.');
    if (!path.isAbsolute(storageRoot)) throw new HubError('PROFILE_STORAGE', 'Profile storage requires an absolute local folder.');
    this.root = path.join(storageRoot, this.provider + '-profiles');
    this.file = path.join(this.root, 'profiles.json');
  }
  private read(): ClaudeAccountProfile[] {
    if (!fs.existsSync(this.root)) return [];
    if (!fs.lstatSync(this.root).isDirectory() || fs.lstatSync(this.root).isSymbolicLink()) throw new HubError('PROFILE_STORAGE', 'The profile folder must be a real local folder.');
    if (!fs.existsSync(this.file)) return [];
    try {
      if (!fs.lstatSync(this.file).isFile() || fs.lstatSync(this.file).isSymbolicLink() || fs.statSync(this.file).size > 32768) throw new Error();
      const value = registrySchema.parse(JSON.parse(fs.readFileSync(this.file, 'utf8')));
      if (new Set(value.profiles.map((p) => p.id)).size !== value.profiles.length) throw new Error();
      return value.profiles;
    } catch { throw new HubError('PROFILE_STORAGE', 'The profile registry could not be read. Existing files were preserved.'); }
  }
  forProvider(provider: ProfileProvider) {
    return provider === this.provider ? this : new ClaudeProfiles(this.storageRoot, this.home, this.defaultDirectory, provider);
  }
  list() { return this.read(); }
  all() { return PROFILE_PROVIDERS.flatMap((provider) => this.forProvider(provider).list().map((p) => provider === 'claude' ? p : { ...p, provider })); }
  owner(id: string) {
    const matches = this.all().filter((p) => p.id === id);
    if (matches.length !== 1) throw new HubError('PROFILE_NOT_FOUND', 'Choose a profile saved on this computer.');
    return this.forProvider(matches[0].provider ?? 'claude');
  }
  private write(profiles: ClaudeAccountProfile[]) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.read(); // Reject redirected or invalid registries before replacing anything.
    const temporary = path.join(this.root, `.profiles-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, profiles }, null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.file);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  create(name: string): ClaudeAccountProfile {
    const parsed = nameSchema.safeParse(name);
    if (!parsed.success) throw new HubError('PROFILE_NAME', 'Use a profile name between 1 and 60 characters.');
    const profiles = this.read();
    if (profiles.length >= 10) throw new HubError('PROFILE_LIMIT', 'Up to ten named profiles per provider are supported.');
    if (profiles.some((p) => p.name.toLowerCase() === parsed.data.toLowerCase())) throw new HubError('PROFILE_NAME', 'Choose a unique profile name.');
    const profile = { id: randomUUID(), name: parsed.data, createdAt: new Date().toISOString() };
    this.write([...profiles, profile]);
    this.directory(profile.id);
    return profile;
  }
  rename(id: string, name: string): ClaudeAccountProfile {
    const profiles = this.read(); const profile = profiles.find((p) => p.id === id);
    if (!profile) throw new HubError('PROFILE_NOT_FOUND', 'This account profile is unavailable. Select another profile in the channel’s settings.');
    const parsed = nameSchema.safeParse(name);
    if (!parsed.success || profiles.some((p) => p.id !== id && p.name.toLowerCase() === parsed.data.toLowerCase())) throw new HubError('PROFILE_NAME', 'Use a unique profile name between 1 and 60 characters.');
    const renamed = { ...profile, name: parsed.data }; this.write(profiles.map((p) => p.id === id ? renamed : p)); return renamed;
  }
  directory(id: string): string {
    if (!z.uuid().safeParse(id).success || !this.read().some((p) => p.id === id)) throw new HubError('PROFILE_NOT_FOUND', 'This account profile is unavailable. Select another profile in the channel’s settings.');
    const directory = path.join(this.root, id);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw new HubError('PROFILE_STORAGE', 'The profile configuration folder must not be a link.');
    return directory;
  }
  /**
   * Which account a sign-in is: the email and organization Claude Code keeps beside its settings (`.claude.json`,
   * `oauthAccount`). Only those two fields are kept; credentials live in another file and are not opened.
   */
  private identity(directory: string | null) {
    const file = directory ? path.join(directory, '.claude.json') : path.join(this.home, '.claude.json');
    try {
      const stat = fs.lstatSync(file); if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return null;
      const account = (JSON.parse(fs.readFileSync(file, 'utf8')) as { oauthAccount?: { emailAddress?: unknown; organizationName?: unknown } }).oauthAccount;
      return typeof account?.emailAddress === 'string' ? { email: account.emailAddress, organization: typeof account.organizationName === 'string' ? account.organizationName : null } : null;
    } catch { return null; }
  }
  /**
   * What each Claude sign-in is called, so every channel shows whose account it runs on: a profile by its name, and
   * the default sign-in by the profile signed in to the same account (else its email). `tone` picks its colour.
   */
  labels(): AccountLabels {
    const profiles = this.read(); const result: AccountLabels = { default: null, profiles: {} };
    const identities = profiles.map((profile) => this.identity(path.join(this.root, profile.id))); const keys = identities.map((identity) => identity && accountKey(identity));
    profiles.forEach((profile, tone) => { result.profiles[profile.id] = { name: profile.name, tone }; });
    for (const provider of PROFILE_PROVIDERS) if (provider !== 'claude') {
      this.forProvider(provider).list().forEach((profile, tone) => { result.profiles[profile.id] = { name: profile.name, tone }; });
    }
    // Two named profiles on one account share its limits; the default sign-in on a profile's account is the usual set-up.
    // An account is an email in an organization: one email can be in several, each with limits of its own.
    const accounts = new Map<string, { email: string; organization: string | null; names: string[] }>();
    profiles.forEach((profile, index) => { const identity = identities[index]; if (!identity) return; const key = accountKey(identity); const group = accounts.get(key) ?? { email: identity.email, organization: identity.organization, names: [] }; group.names.push(profile.name); accounts.set(key, group); });
    const sameAccount = [...accounts.values()].filter((group) => group.names.length > 1); if (sameAccount.length) result.sameAccount = sameAccount;
    const own = this.identity(this.defaultDirectory); if (!own) return result;
    const same = keys.indexOf(accountKey(own));
    const label: AccountLabel = same >= 0 ? { name: profiles[same].name, tone: same } : { name: own.email, tone: profiles.length };
    return { ...result, default: label, ...(same >= 0 ? { defaultProfile: profiles[same].id } : {}) };
  }
  environment(base: Record<string, string>, id?: string): Record<string, string> {
    if (!id) return Object.fromEntries(Object.entries(base).filter(([key]) => !credentials.has(key.toUpperCase())));
    const directory = this.directory(id);
    if (this.provider !== 'claude') {
      // Remove inherited sign-in overrides before discovery, login and launch, including mixed-case Windows keys.
      const clean = Object.fromEntries(Object.entries(base).filter(([key]) => !/^(?:CLAUDE_CODE_.*|CODEX_HOME|CODEX_API_KEY|OPENAI_.*|CHATGPT_.*|GEMINI_.*|GOOGLE_.*|AGY_.*|ANTIGRAVITY_.*|HERMES_HOME|HERMES_PROFILE|NOUS_.*|ANTHROPIC_.*|.*_API_KEY)$/i.test(key)));
      if (this.provider === 'codex') return { ...clean, CODEX_HOME: directory };
      if (this.provider === 'hermes') return { ...clean, HERMES_HOME: directory };
      // agy's OS keyring is shared even across homes. Let the CLI store this profile's login in its own private home.
      return { ...clean, USERPROFILE: directory, HOME: directory, APPDATA: directory, LOCALAPPDATA: directory, XDG_CONFIG_HOME: directory,
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', AGY_ENABLE_SHARED_SERVER: 'false', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
    }
    const env = Object.fromEntries(Object.entries(base).filter(([key]) => !authOverrides.has(key.toUpperCase())));
    return { ...env, CLAUDE_CONFIG_DIR: directory };
  }
}
