import { createPrivateKey, generateKeyPairSync, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CONNECTOR_GRANT_MS, CONNECTOR_WINDOW_MS, type ConnectedAssistant, type ConnectorRequest, type ConnectorStatus } from '../../../shared/connector';
import type { RemoteProject } from '../../../shared/remote';
import { HubError } from '../cli/engine-adapter';
import { folderKey } from '../remote/project-folders';
import type { SecretCipher } from '../remote/screen-sharing';
import { load, save } from '../workbench/local-store';
import { ConnectorLink, type Asked, type Reply } from './link';

const FILE = 'connector.json';
/** Its presence shows the feature (docs/plans/trace-connector.md, section 13: the owner alone until both security reviews). */
const PREVIEW = 'connector-preview';
const MAX_TRIES = 5; const MAX_CALLS = 60; const MAX_CHANNELS = 64;
/** The makers whose assistants may sign in; the relay checks too, and is not relied on. */
const DOMAINS = ['claude.ai', 'chatgpt.com'];
const assistantSchema = z.object({ id: z.uuid(), name: z.string().min(1).max(60), domain: z.string().max(253), added: z.iso.datetime(), lastUsed: z.iso.datetime().nullable(), projects: z.array(z.string().max(4096)).max(200) }).strict();
/** `key`: the private key, only as the system encrypts it (safeStorage). */
const fileSchema = z.object({ enabled: z.boolean(), host: z.string().max(253).nullable(), publicKey: z.string().max(100).nullable(), key: z.string().max(4096).nullable(), assistants: z.array(assistantSchema).max(20) }).strict();
type Saved = z.infer<typeof fileSchema>;
const EMPTY: Saved = { enabled: false, host: null, publicKey: null, key: null, assistants: [] };
export const connectorSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('connector-status') }).strict(), z.object({ action: z.literal('connector-key') }).strict(),
  z.object({ action: z.literal('connector-address'), address: z.string().max(400) }).strict(), z.object({ action: z.literal('connector-enable'), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('connector-sign-in'), open: z.boolean() }).strict(), z.object({ action: z.literal('connector-project'), id: z.uuid(), directory: z.string().min(1).max(4096), on: z.boolean() }).strict(),
  z.object({ action: z.literal('connector-disconnect'), id: z.uuid() }).strict(), z.object({ action: z.literal('connector-remove') }).strict(),
]) satisfies z.ZodType<ConnectorRequest>;

/** A channel as the connector may list it. `run`: which run of it this is, or null when it is stopped. */
export interface ConnectorChannel { sessionId: string; run: string | null; name: string; engine: string; agent: string; directory: string | null; waiting: boolean }
export interface ConnectorHost {
  channels(): ConnectorChannel[]; projects(): RemoteProject[];
  /** Why a folder may not be shared (remoteGuard), or null. */
  refusal(directory: string): string | null;
  redact(text: string): string;
  /** An assistant has just signed in: the person is told, whatever window is in front. */
  joined(name: string): void;
}

/**
 * The Trace connector on this computer: an assistant in the cloud reaches it through the person's own relay (relay/).
 * Everything that matters is decided here, also when the relay is against us: which assistants are known, what each may
 * see, and whether a sign-in's code is right.
 */
export class Connector {
  private link: ConnectorLink | null = null; private saved: Saved; private signIn: { code: string; until: number; tries: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private ids = new Map<string, string>(); private calls = new Map<string, number[]>();
  /** `local` (tests): the relay may be on this computer, without HTTPS. */
  constructor(private root: string, private cipher: SecretCipher, private host: ConnectorHost, private local = false) { this.saved = load(root, FILE, fileSchema, EMPTY); }

  start() { if (this.preview && this.saved.enabled) this.connect(); }
  stop() { this.endSignIn(); this.link?.stop(); this.link = null; }
  /** The computer woke up. */
  wake() { this.link?.wake(); }
  private get preview() { return fs.existsSync(path.join(this.root, PREVIEW)); }

  status(): ConnectorStatus {
    const { enabled, host, publicKey, assistants } = this.saved;
    return { preview: this.preview, canEncrypt: this.cipher.available(), enabled, host, publicKey, state: this.link?.state ?? 'off', problem: this.link?.problem ?? null,
      signIn: this.signIn ? { code: this.signIn.code, expiresAt: new Date(this.signIn.until).toISOString() } : null, assistants: assistants.map((item) => ({ ...item, projects: [...item.projects] })),
      projects: this.host.projects().map(({ directory, name }) => ({ directory, name, refusal: this.host.refusal(directory) })) };
  }

  request(payload: unknown): ConnectorStatus {
    const request = connectorSchema.parse(payload);
    if (request.action !== 'connector-status' && !this.preview) throw new HubError('CONNECTOR_PREVIEW', 'The Trace connector is not available yet.');
    switch (request.action) {
      case 'connector-key': this.makeKey(); break;
      case 'connector-address': this.save({ host: this.address(request.address) }); if (this.saved.enabled) this.connect(); break;
      case 'connector-enable': {
        if (request.enabled && (!this.saved.key || !this.saved.host)) throw new HubError('CONNECTOR_SETUP', 'Publish the relay and enter its address first.');
        this.save({ enabled: request.enabled }); if (request.enabled) this.connect(); else this.stop(); break;
      }
      case 'connector-sign-in': if (request.open) this.openSignIn(); else this.endSignIn(); break;
      case 'connector-project': this.share(request.id, request.directory, request.on); break;
      // Trace forgets it first, so it ends here at once; the relay then ends its sign-in, now or when it is next reached.
      case 'connector-disconnect': this.save({ assistants: this.saved.assistants.filter((item) => item.id !== request.id) }); this.sayGrants(); break;
      case 'connector-remove': this.sayNone(); this.stop(); this.saved = EMPTY; fs.rmSync(path.join(this.root, FILE), { force: true }); break;
    }
    return this.status();
  }

  // --- Setting up

  private makeKey() {
    if (this.saved.key) return; if (!this.cipher.available()) throw new HubError('CONNECTOR_KEYCHAIN', 'This computer cannot encrypt the connector’s key, so the connector cannot be used here.');
    const pair = generateKeyPairSync('ed25519');
    this.save({ key: this.cipher.encrypt(pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')), publicKey: Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64') });
  }
  /** What the person pasted, as the relay's host alone. */
  private address(text: string) {
    const typed = text.trim(); const url = URL.canParse(typed) ? new URL(typed) : URL.canParse(`https://${typed}`) ? new URL(`https://${typed}`) : null; const local = this.local && url?.hostname === '127.0.0.1';
    if (!url || (url.protocol !== 'https:' && !local) || url.username || url.password || (url.port && !local) || !['/', '/mcp', '/mcp/'].includes(url.pathname) || url.search || url.hash || (!local && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(url.hostname))) throw new HubError('CONNECTOR_ADDRESS', 'Enter the address the relay was published at, such as https://trace-connector.your-name.workers.dev.');
    return url.host;
  }
  private connect() {
    this.link?.stop(); this.link = null; const { key, host } = this.saved; if (!key || !host) return;
    let secret; try { secret = createPrivateKey({ key: Buffer.from(this.cipher.decrypt(key), 'base64'), type: 'pkcs8', format: 'der' }); } catch { throw new HubError('CONNECTOR_KEY', 'The connector’s key could not be read on this computer. Remove the connector and set it up again.'); }
    this.link = new ConnectorLink(`${this.local && host.startsWith('127.0.0.1') ? 'http' : 'https'}://${host}`, secret, { ready: () => { this.sayGrants(); if (this.signIn) this.link?.say({ type: 'window', open: true }); }, asked: (message) => this.answer(message) });
  }

  // --- Signing in an assistant

  private openSignIn() {
    if (this.link?.state !== 'connected') throw new HubError('CONNECTOR_OFFLINE', 'The relay is not connected yet. Try again when it says Connected.');
    this.endSignIn(); const timer = setTimeout(() => this.endSignIn(), CONNECTOR_WINDOW_MS); timer.unref?.();
    this.signIn = { code: String(randomInt(0, 100_000_000)).padStart(8, '0'), until: Date.now() + CONNECTOR_WINDOW_MS, tries: 0, timer }; this.link.say({ type: 'window', open: true });
  }
  private endSignIn() { if (!this.signIn) return; clearTimeout(this.signIn.timer); this.signIn = null; this.link?.say({ type: 'window', open: false }); }
  private checkCode(message: Extract<Asked, { type: 'code' }>): Reply {
    const open = this.signIn; if (!open || open.until <= Date.now() || !DOMAINS.includes(message.client.domain)) return { ok: false, code: 'CLOSED', message: 'Sign-in is closed.' };
    const typed = Buffer.from(message.code.padEnd(16)); const right = Buffer.from(open.code.padEnd(16));
    if (typed.length !== right.length || !timingSafeEqual(typed, right)) {
      const left = MAX_TRIES - ++open.tries; if (left > 0) return { ok: false, code: 'WRONG', message: `That is not the code Trace shows. ${left} ${left === 1 ? 'try' : 'tries'} left.` };
      this.endSignIn(); return { ok: false, code: 'CLOSED', message: 'Too many wrong codes. Sign-in is closed.' };
    }
    // The code is used up. One sign-in for each maker: connecting again replaces the earlier one, and starts with no project.
    this.endSignIn(); const { domain } = message.client; const name = this.plain(message.client.name).slice(0, 60) || domain;
    const added: ConnectedAssistant = { id: randomUUID(), name, domain, added: new Date().toISOString(), lastUsed: null, projects: [] };
    this.save({ assistants: [...this.saved.assistants.filter((item) => item.domain !== domain), added] }); this.sayGrants(); this.host.joined(name);
    return { ok: true, value: { grant: added.id } };
  }
  private sayGrants() { this.link?.say({ type: 'grants', ids: this.saved.assistants.map((item) => item.id) }); }
  private sayNone() { this.link?.say({ type: 'grants', ids: [] }); }

  // --- What an assistant may see

  private share(id: string, directory: string, on: boolean) {
    const project = this.host.projects().find((item) => folderKey(item.directory) === folderKey(directory)); const key = folderKey(directory);
    if (on) { if (!project) throw new HubError('PROJECT_UNKNOWN', 'That folder is not one of this computer’s projects.'); const refusal = this.host.refusal(project.directory); if (refusal) throw new HubError('PROJECT_REFUSED', refusal); }
    if (!this.saved.assistants.some((item) => item.id === id)) throw new HubError('CONNECTOR_UNKNOWN', 'That assistant is not connected any more.');
    this.save({ assistants: this.saved.assistants.map((item) => item.id !== id ? item : { ...item, projects: [...item.projects.filter((folder) => folderKey(folder) !== key), ...(on ? [project!.directory] : [])] }) });
  }
  private answer(message: Asked): Reply {
    if (message.type === 'code') return this.checkCode(message);
    const assistant = this.saved.assistants.find((item) => item.id === message.grant);
    if (!assistant || Date.now() - Date.parse(assistant.added) > CONNECTOR_GRANT_MS) return { ok: false, code: 'GRANT', message: 'This assistant is not connected to Trace any more. The person can connect it again in Trace.' };
    const recent = (this.calls.get(assistant.id) ?? []).filter((at) => at > Date.now() - 60_000); if (recent.length >= MAX_CALLS) return { ok: false, code: 'BUSY', message: 'Too many requests. Wait a minute.' };
    this.calls.set(assistant.id, [...recent, Date.now()]);
    if (message.tool !== 'list_channels') return { ok: false, code: 'TOOL', message: 'This version of Trace does not have that tool.' };
    if (!z.object({}).strict().safeParse(message.args).success) return { ok: false, code: 'ARGUMENTS', message: 'list_channels takes nothing.' };
    // Kept to the minute, so a busy assistant does not write the file at every call.
    if (!assistant.lastUsed || Date.now() - Date.parse(assistant.lastUsed) > 60_000) this.save({ assistants: this.saved.assistants.map((item) => item.id === assistant.id ? { ...item, lastUsed: new Date().toISOString() } : item) });
    return { ok: true, value: { channels: this.visible(assistant).slice(0, MAX_CHANNELS) } };
  }
  /** The channels in its projects. A plain terminal and an added agent are left out, and it is not told of them. */
  private visible(assistant: ConnectedAssistant) {
    const projects = this.host.projects().map((item) => ({ ...item, key: folderKey(item.directory) })).sort((a, b) => b.key.length - a.key.length);
    const allowed = new Set(assistant.projects.map(folderKey)); const channels = this.host.channels(); const current = new Set(channels.map((channel) => `${channel.sessionId}:${channel.run}`));
    for (const key of this.ids.keys()) if (!current.has(key)) this.ids.delete(key);
    return channels.flatMap((channel) => {
      if (channel.engine === 'shell' || channel.engine === 'custom' || !channel.directory) return [];
      // The nearest project above it: one inside a shared folder that is a project of its own needs its own yes.
      const at = folderKey(channel.directory); const project = projects.find((item) => at === item.key || at.startsWith(item.key.endsWith(path.sep) ? item.key : item.key + path.sep));
      if (!project || !allowed.has(project.key) || this.host.refusal(project.directory) || this.host.refusal(channel.directory)) return [];
      const run = `${channel.sessionId}:${channel.run}`; const id = this.ids.get(run) ?? randomUUID(); this.ids.set(run, id);
      return [{ id, name: this.plain(channel.name), agent: channel.agent, project: this.plain(project.name), state: !channel.run ? 'stopped' : channel.waiting ? 'waiting for the person' : 'running' }];
    });
  }
  /** One line of text, without control or direction marks, and without the secrets Trace knows the shape of. */
  private plain(text: string) { return this.host.redact(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim().slice(0, 120); }
  private save(change: Partial<Saved>) { const next = { ...this.saved, ...change }; save(this.root, FILE, next); this.saved = next; }
}
