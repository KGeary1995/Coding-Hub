import { checkTools } from './tool-check';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_PREFERENCES, type HubPreferences, type HubRequest, type HubResponse, type MemoryNote } from '../../../shared/hub';
import { ConfigService, readConfig, updateConfig } from './config';
import { MemoryService, projectSchema } from './memory';
import { DriveMirror } from './drive';
import { MemoryKeys } from './memory-keys';
import { codeOf, keyIdOf } from './sealed-notes';
import type { SecretCipher } from '../remote/screen-sharing';
import { commitStatus } from './commit-status';
import { memoryEntries, projectConfigRoot, projectMemoryKey, useAutomaticKey } from './auto-memory';
import { HubError } from '../cli/engine-adapter';
import { geminiPluginOff } from './gemini-plugin';
import { skillFolder } from './skills';
import { repriced, type TelemetryService } from './telemetry';
import { RulesService } from './rules';
import { defaultDriveDirectory, preferencesSchema } from './preferences';
import { PublishedCatalogService } from './catalog';
import { DeviceSync } from './device-sync';
import { timed } from '../storage/host-health';
/** The settings that may be left out (each then means its default), which update-preferences can unset. */
const OPTIONAL_PREFERENCES = Object.keys(preferencesSchema.shape).filter((key) => preferencesSchema.shape[key as keyof typeof preferencesSchema.shape].safeParse(undefined).success) as [keyof HubPreferences, ...(keyof HubPreferences)[]];
const dir = z.string().min(1).max(4096).refine((value) => !value.includes('\0'), 'Invalid folder.'); const id = z.uuid(); const name = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).refine((value) => !['__proto__', 'constructor', 'prototype'].includes(value), 'Choose another server name.');
export const hubRequestSchema = z.discriminatedUnion('action', [
  // The registry holds up to 200 folders (100 projects plus prepared coaching folders) and the panel adds workspace folders.
  z.object({ action: z.literal('rules-read'), directories: z.array(dir).max(250) }).strict(),
  z.object({ action: z.literal('rules-forget'), directory: dir }).strict(),
  z.object({ action: z.literal('rules-save'), content: z.string().max(60000), revision: z.string().regex(/^[a-f0-9]{64}$/), targets: z.array(z.object({ directory: dir, claudeHash: z.string().regex(/^[a-f0-9]{64}$/), codexHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(250), approve: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal('rules-approve'), revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ action: z.literal('inventory'), directory: dir.nullable(), previews: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('extension-preview'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('toggle-server'), id, enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('remove-server'), id }).strict(),
  z.object({ action: z.literal('toggle-extension'), id, enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('tools-check'), directory: dir.nullable() }).strict(),
  z.object({ action: z.literal('add-server'), directory: dir.nullable(), engine: z.enum(['claude', 'codex', 'gemini']), scope: z.enum(['user', 'project']), name, command: z.string().max(4096), args: z.array(z.string().max(4096)).max(100), envNames: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(100), url: z.url().refine((s) => ['http:', 'https:'].includes(new URL(s).protocol), 'Use an HTTP URL.').optional() }).strict().refine((r) => r.url || r.command.trim(), 'Provide a command or URL.'),
  z.object({ action: z.literal('drive-conflicts'), project: projectSchema }).strict(),
  z.object({ action: z.literal('drive-resolve'), project: projectSchema, id, localHash: z.string().regex(/^[a-f0-9]{64}$/), remoteHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ action: z.literal('memory-list'), project: projectSchema }).strict(),
  z.object({ action: z.literal('memory-items'), project: projectSchema }).strict(),
  z.object({ action: z.literal('memory-key'), directory: dir }).strict(),
  z.object({ action: z.literal('memory-projects') }).strict(),
  z.object({ action: z.literal('memory-commits'), directory: dir, shas: z.array(z.string().regex(/^[0-9a-fA-F]{7,64}$/)).max(10) }).strict(),
  z.object({ action: z.literal('memory-entries'), directory: dir }).strict(),
  z.object({ action: z.literal('memory-use-auto-key'), directory: dir }).strict(),
  z.object({ action: z.literal('memory-write'), project: projectSchema, title: z.string().min(1).max(200), content: z.string().min(1).max(60000), author: z.enum(['claude', 'codex', 'human']), supersedes: z.uuid().optional() }).strict(),
  z.object({ action: z.literal('memory-write-many'), notes: z.array(z.object({ project: projectSchema, title: z.string().min(1).max(200), content: z.string().min(1).max(60000), author: z.enum(['claude', 'codex', 'human']), supersedes: z.uuid().optional() }).strict()).min(1).max(100) }).strict(),
  z.object({ action: z.literal('memory-install'), project: projectSchema.optional(), directory: dir }).strict(),
  z.object({ action: z.literal('save-preferences'), preferences: preferencesSchema }).strict(),
  z.object({ action: z.literal('update-preferences'), changes: preferencesSchema.partial(), unset: z.array(z.enum(OPTIONAL_PREFERENCES)).max(OPTIONAL_PREFERENCES.length).optional() }).strict(),
  z.object({ action: z.literal('device-sync-resolve'), document: z.enum(['settings', 'rules']), keep: z.enum(['local', 'remote']) }).strict(),
  ...(['usage', 'catalog', 'preferences', 'drive-status', 'device-sync-status', 'device-sync-now', 'synced-projects'] as const).map((action) => z.object({ action: z.literal(action) }).strict()),
  z.object({ action: z.literal('drive-sync'), project: projectSchema }).strict(), z.object({ action: z.literal('memory-place'), project: projectSchema }).strict(),
  z.object({ action: z.literal('memory-keep'), project: projectSchema, on: z.boolean() }).strict(),
  z.object({ action: z.literal('memory-choose'), project: projectSchema }).strict(), z.object({ action: z.literal('memory-lock-set'), on: z.boolean() }).strict(),
  z.object({ action: z.literal('memory-lock-code'), code: z.string().min(1).max(200) }).strict(), z.object({ action: z.literal('memory-strangers'), project: projectSchema }).strict(),
  z.object({ action: z.literal('memory-bring-in'), project: projectSchema, ids: z.array(z.uuid()).min(1).max(5000) }).strict(),
  ...(['memory-undecided', 'memory-lock', 'memory-lock-fetch', 'memory-lock-show'] as const).map((action) => z.object({ action: z.literal(action) }).strict()),
]);
export class HubService {
  readonly configs = new ConfigService();
  readonly rules: RulesService;
  readonly memory: MemoryService;
  readonly drive: DriveMirror;
  readonly devices: DeviceSync;
  readonly preferencesPath: string;
  private projects = new Set<string>();
  /** Keeps a project's notes in the 30-second Drive sync and starts syncing it now, without waiting for it. */
  trackProject(project: string) { void this.syncProject(project); }
  /** trackProject, finished: for a launch that should start with the notes other computers wrote. Never throws (offline folders retry later). */
  syncProject(project: string): Promise<void> {
    this.projects.add(project); const work = this.drive.syncLater(project).then(() => {}, () => { /* Retried by the interval. */ });
    this.pending.add(work); void work.finally(() => this.pending.delete(work)); return work;
  }
  /** Syncs started by trackProject or syncProject, so quitting can let a session's last summary reach Drive. */
  private pending = new Set<Promise<void>>();
  /** Goes through the notes on Drive after encryption was turned on or off, without the request waiting for it. */
  private sweepSoon() { void this.drive.sweep(this.held).then(() => {}, () => { /* The next tick goes on with it. */ }).then(() => { for (const project of this.projects) this.trackProject(project); }); }
  /** Waits up to `limit` milliseconds for those syncs: call after AutoMemory.drain, before close(). */
  async drain(limit: number) { await Promise.race([Promise.allSettled([...this.pending]), new Promise((resolve) => setTimeout(resolve, limit).unref?.())]); }
  private interval: ReturnType<typeof setInterval>;
  telemetry: TelemetryService | null = null;
  readonly catalog: PublishedCatalogService;
  /** Set by main.ts: a project's name for the person (its folder's, its bot's), or null; asking the linked computers for the key with this id; and showing the recovery code in a dialog of the host's, so it never reaches the window. */
  projectName: (project: string) => string | null = () => null;
  askComputers: ((keyId: string) => Promise<Buffer>) | null = null;
  showCode: ((code: string) => Promise<void>) | null = null;
  readonly keys: MemoryKeys;
  /** `cipher`: the system's encryption, for the key of encrypted notes on Drive. */
  constructor(root: string, cipher: SecretCipher | null = null) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 }); this.preferencesPath = path.join(root, 'preferences.json');
    this.rules = new RulesService(root); this.catalog = new PublishedCatalogService(root);
    this.memory = new MemoryService(path.join(root, 'memory')); this.keys = new MemoryKeys(root, cipher); this.drive = new DriveMirror(this.memory, () => this.preferences(), this.keys);
    this.devices = new DeviceSync(root, () => this.preferences(), (preferences) => this.execute({ action: 'save-preferences', preferences }), this.rules,
      // Every run, Gemini CLI's too: device sync keeps Gemini records out of `<id>.json` (an older Trace refuses that whole
      // file for one record it does not know) and writes them to `<id>.gemini.json` instead. Without a usage store (usage.db
      // could not be opened) there is nothing to publish: null, not an empty list that would wipe this computer's shared history.
      () => this.telemetry?.list() ?? null);
    this.interval = setInterval(() => void this.tick(), 30000);
  }
  /** One at a time: a slow Drive folder can take longer to list than the 30 seconds between ticks. */
  private ticking = false;
  /** Set by main.ts: while true (a backup copying storage, an update restart), the tick writes nothing and the next one runs as usual. */
  held: () => boolean = () => false;
  private async tick() {
    if (this.ticking || this.held()) return; this.ticking = true;
    try {
      for (const project of [...this.projects]) { if (this.held()) return; try { await this.drive.syncLater(project); } catch { /* Offline sync retries; originals remain local. */ } }
      if (this.held()) return; try { await this.drive.sweep(this.held); } catch { /* Offline, or the key is not here: the next tick retries. */ }
      // Labelled for the stall record: device sync reads and writes the Drive folder synchronously, so what it reads is fetched first.
      if (this.held()) return; await this.devices.warm(); if (this.held()) return; try { timed('hub-tick', () => this.devices.sync()); } catch { /* Reported in Settings; the next tick retries. */ }
    } finally { this.ticking = false; }
  }
  preferences(): HubPreferences {
    const cfg = readConfig(this.preferencesPath); if (!cfg.text) return { ...DEFAULT_PREFERENCES, driveDirectory: defaultDriveDirectory(), prices: [], ...(process.env.CODING_HUB_TEST_NO_GUIDE === '1' ? { guideSeen: true } : {}) };
    const result = preferencesSchema.safeParse(cfg.data); if (!result.success) throw new HubError('PREFERENCES_INVALID', 'Saved preferences are invalid. Existing file was preserved.'); return result.data;
  }
  /**
   * The saved settings (the defaults with none saved) with only `changes` applied and `unset` returned to their defaults,
   * checked whole before they replace the file, and the result. A window's copy may be out of date, so it sends only
   * what the person changed (update-preferences).
   */
  private updatePreferences(changes: Partial<HubPreferences>, unset: (keyof HubPreferences)[]): HubPreferences {
    let saved!: HubPreferences;
    updateConfig(this.preferencesPath, null, (data) => {
      const next: Record<string, unknown> = { ...(Object.keys(data).length ? data : this.preferences()), ...changes }; for (const key of unset) delete next[key];
      const result = preferencesSchema.safeParse(next); if (!result.success) throw new HubError('PREFERENCES_INVALID', 'These settings could not be saved. Saved preferences were kept.');
      saved = result.data; for (const key of Object.keys(data)) delete data[key]; Object.assign(data, saved);
    });
    return saved;
  }
  /**
   * Requests that wait on other programs (Git) or read many notes (Google Drive answers each file in about half a
   * millisecond, and a project holds hundreds): answered without holding the process. Everything else is answered at
   * once by execute.
   */
  async executeAsync(input: unknown): Promise<HubResponse> {
    const parsed = hubRequestSchema.safeParse(input); if (!parsed.success) return this.execute(input); const request = parsed.data as HubRequest;
    switch (request.action) {
      case 'memory-commits': return commitStatus(request.directory, request.shas);
      // Asked again after the wait, as the tick does: a backup or an update restart may have begun while Drive answered.
      case 'device-sync-now': await this.devices.warm(); if (this.held()) throw new HubError('BACKUP_BUSY', 'A backup or an update began while Google Drive was being read. Sync again once it has finished.'); return this.execute(input);
      case 'tools-check': return checkTools(request.directory);
      // Only a project with notes here or on Drive joins the 30-second sync, not each partial key typed in the Memory panel.
      // While Drive cannot be read (not mounted yet), it joins, so its notes arrive when Drive does.
      case 'memory-list': { const notes = await this.memory.listLater(request.project); if (notes.length || await this.drive.hasProject(request.project) !== false) this.projects.add(request.project); return notes; }
      case 'memory-items': return this.memory.itemsLater(request.project);
      case 'memory-projects': return this.memory.projectsLater();
      case 'drive-conflicts': return this.drive.conflicts(request.project);
      case 'drive-resolve': await this.drive.resolve(request.project, request.id, request.localHash, request.remoteHash); return null;
      case 'drive-sync': this.projects.add(request.project); return this.drive.syncLater(request.project);
      case 'memory-place': return this.drive.place(request.project);
      case 'memory-keep': { const kept = await this.drive.keep(request.project, request.on, this.devices.machine.name); this.trackProject(request.project); return kept; }
      case 'memory-choose': await this.drive.choose(request.project); this.trackProject(request.project); return null;
      case 'memory-undecided': return (await this.drive.undecided([...this.projects])).map((project) => ({ project, name: this.projectName(project) ?? project.replace(/-[0-9a-f]{10}$/, '') }));
      case 'memory-lock': return this.drive.lock();
      case 'memory-lock-set': await (request.on ? this.drive.lockOn() : this.drive.lockOff()); this.sweepSoon(); return null;
      case 'memory-lock-code': await this.drive.enterCode(request.code); this.sweepSoon(); return null;
      case 'memory-lock-fetch': { const id = await this.drive.missingKey(); if (!this.askComputers) throw new HubError('MEMORY_KEY_NONE', 'No other computer is linked here. Enter the recovery code instead.'); const { choice } = this.keys.state(); const key = await this.askComputers(id); if (keyIdOf(key) !== id) throw new HubError('MEMORY_KEY_WRONG', 'The other computer sent another key, so it was not used.'); /* The answer took up to 2 minutes: a code typed in or the switch turned off since then stands. (A tick may have turned it on by itself, having found the encrypted notes.) */ if (this.keys.key(id) || choice !== 'off' && this.keys.state().choice === 'off') return null; await this.drive.adopt(key); this.sweepSoon(); return null; }
      case 'memory-lock-show': { const key = this.keys.currentKey(); if (!key || !this.showCode) throw new HubError('MEMORY_KEY_NONE', 'This computer has no key to show.'); await this.showCode(codeOf(key)); return null; }
      case 'memory-strangers': return this.drive.strangers(request.project);
      case 'memory-bring-in': { const imported = await this.drive.bringIn(request.project, request.ids); this.trackProject(request.project); return { imported }; }
      // This computer's Git origins are read first (in the background), so its own projects are not offered to clone.
      case 'synced-projects': return this.devices.syncedProjects();
      default: return this.execute(request);
    }
  }
  execute(input: unknown): HubResponse {
    const parsed = hubRequestSchema.safeParse(input); if (!parsed.success) throw new HubError('INVALID_HUB_REQUEST', parsed.error.issues.map((i) => i.message).join(' ')); const request = parsed.data as HubRequest;
    switch (request.action) {
      case 'rules-read': return this.rules.read(request.directories);
      case 'rules-save': return this.rules.save(request.content, request.revision, request.targets, request.approve === true);
      case 'rules-approve': return this.rules.approve(request.revision);
      case 'rules-forget': this.rules.forget(request.directory); return null;
      case 'inventory': { const skill = skillFolder(); return this.configs.inventory(request.directory, request.previews !== false, skill === null ? null : { file: path.join(skill, 'SKILL.md'), on: this.preferences().watchVideos !== false, engines: geminiPluginOff() ? ['claude', 'codex'] : ['claude', 'codex', 'gemini'] }); }
      case 'extension-preview': return this.configs.preview(request.id);
      case 'toggle-server': case 'remove-server': case 'toggle-extension': this.configs.mutate(request); return null;
      case 'add-server': this.configs.add(request); return null;
      case 'memory-key': return projectMemoryKey(request.directory);
      // Git and the Drive folder are read asynchronously: the IPC handler awaits them (see executeAsync).
      case 'memory-commits': case 'memory-list': case 'memory-items': case 'memory-projects': case 'drive-conflicts': case 'drive-resolve': case 'drive-sync': case 'memory-place': case 'memory-keep': case 'memory-choose': case 'memory-undecided': case 'memory-lock': case 'memory-lock-set': case 'memory-lock-code': case 'memory-lock-fetch': case 'memory-lock-show': case 'memory-strangers': case 'memory-bring-in': case 'synced-projects': case 'tools-check': throw new HubError('HUB_ASYNC', `${request.action} is answered by executeAsync.`);
      // The note is saved here at once; Drive gets it in the background (offline notes sync on the next retry).
      case 'memory-write': { const note = this.memory.write(request.project, request.title, request.content, request.author, request.supersedes); this.trackProject(request.project); return note; }
      // One Drive sync per project for the lot. Notes saved before a failure stay saved, and the message says how many.
      case 'memory-write-many': {
        const notes: MemoryNote[] = [];
        try { for (const each of request.notes) notes.push(this.memory.write(each.project, each.title, each.content, each.author, each.supersedes)); }
        catch (error) { if (!notes.length) throw error; throw new HubError('MEMORY_PARTIAL', `${notes.length} of ${request.notes.length} notes were saved; the rest were not: ${error instanceof Error ? error.message : 'the note could not be saved.'}`); }
        finally { for (const project of new Set(notes.map((note) => note.project))) this.trackProject(project); }
        return notes;
      }
      // Without a key, use the automatic one so sessions started in Trace and from other terminals share notes.
      case 'memory-entries': return memoryEntries(request.directory, this.memory.root);
      case 'memory-use-auto-key': return useAutomaticKey(request.directory, this.memory.root, path.join(__dirname, 'memory-server.js'), process.execPath);
      case 'memory-install': {
        // Sessions read a project's MCP files from the repository's top folder; an entry in a subfolder is never used.
        const root = projectConfigRoot(request.directory);
        if (path.resolve(request.directory) !== root) throw new HubError('MEMORY_ROOT', `Install memory in the repository's top folder, ${root}. CLIs read project MCP settings from there.`);
        this.memory.install(request.directory, request.project ?? projectMemoryKey(request.directory), path.join(__dirname, 'memory-server.js'), process.execPath); return null;
      }
      case 'catalog': { const { asOf, claudeModels } = this.catalog.current(); return { asOf, claudeModels }; }
      case 'preferences': return this.preferences();
      case 'save-preferences': updateConfig(this.preferencesPath, null, (data) => { for (const key of Object.keys(data)) delete data[key]; Object.assign(data, request.preferences); }); return null;
      case 'update-preferences': return this.updatePreferences(request.changes, request.unset ?? []);
      case 'usage': {
        const local = this.telemetry?.list() ?? []; const runs = new Set(local.map((record) => record.runId)); const rates = this.preferences().prices;
        // Other computers' runs are priced with this computer's rates, like its own: each model's tokens at its rate (repriced).
        const others = this.devices.otherUsage().filter((record) => !runs.has(record.runId)).map((record) => repriced(record, rates));
        return [...local, ...others];
      }
      case 'device-sync-status': return this.devices.status();
      // Sync now publishes this computer's usage at once; the 30-second tick does so at most every few minutes.
      case 'device-sync-now': return this.devices.sync(true);
      case 'device-sync-resolve': return this.devices.resolve(request.document, request.keep);
      case 'drive-status': return this.drive.status();
    }
  }
  /** Publishes the usage recorded since the last publish first, so other computers do not wait for the next start for it. */
  close() { clearInterval(this.interval); try { this.devices.sync(true); } catch { /* The next start publishes it. */ } this.telemetry?.close(); }
}
