import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { DEFAULT_PREFERENCES, type DeviceSyncStatus, type HubPreferences, type SyncedComputer, type SyncedDocument, type SyncedProject, type UsageRecord, type DayUsage, type DayElsewhere } from '../../../shared/hub';
import type { ProjectTemplate } from '../../../shared/productivity';
import { AGENT_ID, agentDefinitionSchema, type AgentDefinition } from '../../../shared/agent-definition';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';
import { templateSchema } from '../workbench/workflows';
import { preferencesSchema } from './preferences';
import { driveFolderProblem } from './drive';
import type { RulesService } from './rules';

/**
 * Carries settings, shared rules, project templates and usage between computers through the same Drive folder that
 * syncs memory notes. Settings and rules are merged three ways against what was last synced: a change on one side is
 * taken, and a change on both sides is held as a conflict for the person to settle. Templates never change after they
 * are saved, so they merge as a set (deletions included). Each computer writes only its own usage file. Custom agent
 * definitions merge one by one (`agents`); one that arrives is Off until confirmed on this computer, and which agents are
 * confirmed (agents-confirmed.json) never syncs.
 */
export const SYNC_FOLDER = 'AI-Coding-Hub-Sync';
const LINEAGE = 50;
const PORTABLE = ['prices', 'terminalFontSize', 'terminalWebGL', 'automaticMemory'] as const;
const settingsSchema = preferencesSchema.pick({ prices: true, terminalFontSize: true, terminalWebGL: true, automaticMemory: true });
const rulesSchema = z.object({ content: z.string().max(60000) }).strict();
const machineSchema = z.object({ id: z.uuid(), name: z.string().min(1).max(100) }).strict();
/**
 * Not strict: a field a newer Trace adds to a usage record is dropped here, instead of the whole computer's usage file
 * being refused (older versions on the person's other computers still read what this one writes).
 */
const usageSchema = z.object({
  conversationId: z.string().max(200).optional(), source: z.enum(['claude-session-jsonl', 'codex-rollout-jsonl']).optional(), confidence: z.literal('reported').optional(),
  costBasis: z.enum(['configured-model-rates', 'unpriced']).optional(), incomplete: z.literal(true).optional(), eventCount: z.number().int().min(0).optional(), runId: z.string().min(1).max(100), sessionId: z.string().min(1).max(100),
  engine: z.enum(['claude', 'codex']), model: z.string().max(200), cwd: z.string().max(4096), timestamp: z.iso.datetime(), input: z.number().min(0), output: z.number().min(0), cached: z.number().min(0),
  cacheWrite: z.number().min(0), cacheWrite5m: z.number().min(0).optional(), reasoning: z.number().min(0).nullable(), context: z.object({ used: z.number().min(0), limit: z.number().min(0) }).nullable(), cost: z.number().min(0).nullable(),
  // Each model's tokens (from 1.60), so a run with subagents or suggestions on other models is priced right here; optional, so older files still read, and an older Trace drops it.
  models: z.array(z.object({ model: z.string().max(200), input: z.number().min(0), output: z.number().min(0), cached: z.number().min(0), cacheWrite: z.number().min(0), cacheWrite5m: z.number().min(0).optional() })).max(50).optional(),
});
/**
 * Gemini CLI runs, in their own file (`<id>.gemini.json`): a Gemini record in `<id>.json` would fail an older version's
 * whole read of it (its schema takes Claude and Codex only), losing all of this computer's usage there.
 */
const geminiUsageSchema = usageSchema.extend({ engine: z.literal('gemini'), source: z.literal('cli-logs').optional() });
/** Hermes Agent's runs (docs/hermes.md), in their own file (`<id>.hermes.json`) for the same reason. */
const hermesUsageSchema = usageSchema.extend({ engine: z.literal('hermes'), source: z.literal('acp').optional(), agent: z.string().max(200).optional(), unreported: z.literal(true).optional() });
/** This computer's usage is gathered (a full rebuild of every run's totals) and published at most this often. */
const USAGE_EVERY = 5 * 60_000;
const hashes = z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(LINEAGE);
const documentSchema = <T extends z.ZodType>(value: T) => z.object({ version: z.literal(1), machine: machineSchema, updatedAt: z.iso.datetime(), value }).strict();
/**
 * Settings and rules carry their lineage: the hashes of the versions they were built on, oldest first, ending with their
 * own. A version from another computer is only taken without asking when it descends from what this computer last
 * synced; two computers that each published while Drive was offline therefore show as a conflict, not a silent overwrite.
 */
const versionedSchema = <T extends z.ZodType>(value: T) => documentSchema(value).extend({ history: hashes.default([]) });
const addressDocument = documentSchema(z.object({ url: z.string().max(500).nullable() }).strict());
/** A custom agent's definition, or null where a computer removed it (so a missing file is never read as a removal). */
const agentDocument = documentSchema(agentDefinitionSchema.nullable());
/** A project as another computer can use it: its GitHub repository, which it can clone (several projects; owner's choice 2026-11-25: projects sync). */
const projectSchema = z.object({ name: z.string().min(1).max(200), repository: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/) }).strict();
const projectsDocument = documentSchema(z.array(projectSchema).max(50));
/** How long a recent project without a GitHub origin waits before its origin is read again. */
const REMOTE_AGAIN = 10 * 60_000;
/**
 * A GitHub remote's owner/repository (with or without .git); anything else is not shared. Read from the start of the
 * address, so github.com named inside another host's address does not count: https, http, git or ssh URLs (any user,
 * www., a port), or the scp form `user@github.com:owner/name`.
 */
export function githubRepository(remote: string): string | null { const match = /^(?:(?:https?|git|ssh):\/\/(?:[^@/\s]+@)?(?:www\.)?github\.com(?::\d{1,5})?\/|[^@/\s:]+@github\.com:)([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(remote.trim()); return match ? `${match[1]}/${match[2]}` : null; }
const settingsDocument = versionedSchema(settingsSchema); const rulesDocument = versionedSchema(rulesSchema); const usageDocument = documentSchema(z.array(usageSchema).max(2000)); const geminiUsageDocument = documentSchema(z.array(geminiUsageSchema).max(2000)); const hermesUsageDocument = documentSchema(z.array(hermesUsageSchema).max(2000));
/** The usage files of engines an older Trace does not read, each beside `<id>.json`: an older one ignores their names. */
type SideDocument = z.ZodType<{ version: 1; machine: z.infer<typeof machineSchema>; updatedAt: string; value: object[] }>;
const SIDE_USAGE: Record<'gemini' | 'hermes', { schema: z.ZodType<object>; document: SideDocument }> = { gemini: { schema: geminiUsageSchema, document: geminiUsageDocument }, hermes: { schema: hermesUsageSchema, document: hermesUsageDocument } };
type Machine = z.infer<typeof machineSchema>;
/**
 * This computer's day total (`<id>.days.json`, after 1.70.3; an older Trace's usage names skip it): new tokens and cost
 * from the CLIs' own logs, as its status bar counts them, so the other computers' Today adds it in (owner, 2026-12-12).
 */
const dayDocument = documentSchema(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), tokens: z.number().int().min(0), cost: z.number().min(0).nullable() }).strict());
/** It is written at most this often while it grows, and at once for Sync now: each write is a Drive upload. */
const DAY_EVERY = 60_000;
type SyncedValue = { settings: z.infer<typeof settingsSchema>; rules: z.infer<typeof rulesSchema> };
type Held = z.infer<typeof settingsDocument> | z.infer<typeof rulesDocument>;
const stateSchema = z.object({
  base: z.object({ settings: z.string().nullable(), rules: z.string().nullable() }).strict(),
  lineage: z.object({ settings: hashes, rules: hashes }).strict().default({ settings: [], rules: [] }),
  /** The sync folder the template baseline belongs to; a different folder starts a new baseline instead of implying deletions. */
  folder: z.string().max(4096).nullable().default(null),
  templates: z.array(z.uuid()).max(500), usage: z.string().nullable(), lastSync: z.iso.datetime().nullable(),
  /** Each custom agent's definition as last synced (its hash), and the sync folder that belongs to. */
  agents: z.object({ folder: z.string().max(4096).nullable(), base: z.record(z.string().regex(AGENT_ID), z.string().regex(/^[a-f0-9]{64}$/)) }).strict().default({ folder: null, base: {} }),
  pending: z.object({ settings: settingsDocument.optional(), rules: rulesDocument.optional() }).strict(),
  rulesFrom: z.object({ name: z.string().max(100), at: z.iso.datetime() }).strict().nullable(),
  /** The Drive folder Trace moved this computer to by itself, and the one it left: it moves to a folder once, so moving back stays. */
  moved: z.object({ from: z.string().max(4096), to: z.string().max(4096), computers: z.array(z.string().max(100)).max(50), at: z.iso.datetime() }).strict().optional(),
}).strict();
type State = z.infer<typeof stateSchema>;
const EMPTY: State = { base: { settings: null, rules: null }, lineage: { settings: [], rules: [] }, folder: null, templates: [], usage: null, lastSync: null, agents: { folder: null, base: {} }, pending: {}, rulesFrom: null };
/** The custom agents' store (electron/services/agents/agents.ts), as sync sees it. */
export interface SyncedAgents {
  /** Every definition file here by id; null for one that is there but not valid (left alone). */
  definitions(): Map<string, AgentDefinition | null>;
  modifiedAt(id: string): number;
  /** Writes another computer's definition here, unconfirmed (Off); false when it could not be added. */
  receive(definition: AgentDefinition, from: string): boolean;
  remove(id: string): void;
}
/** Claude account profiles belong to the computer that made a template; an imported template uses this computer's default account. */
function portable(template: ProjectTemplate): ProjectTemplate {
  const copy = structuredClone(template); for (const session of copy.workspace.sessions) delete (session.config as { accountProfileId?: string }).accountProfileId; return copy;
}
const extend = (lineage: string[], hash: string) => [...lineage.filter((item) => item !== hash), hash].slice(-LINEAGE);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function readJson<T>(file: string, schema: z.ZodType<T>): T | null {
  let stat: fs.Stats; try { stat = fs.lstatSync(file); } catch { return null; }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 4 * 1024 * 1024) throw new HubError('SYNC_FILE', `${path.basename(file)} in the sync folder is not a regular file under 4 MiB.`);
  // A truncated file is no valid JSON: the same error as one that fails the schema, not a generic one.
  let value: unknown; try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { value = undefined; }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HubError('SYNC_FILE', `${path.basename(file)} in the sync folder could not be read. It was left as it is.`);
  return parsed.data;
}
function writeJson(file: string, value: unknown) {
  try { if (fs.lstatSync(file).isSymbolicLink()) throw new HubError('SYNC_FILE', 'Sync files must not be links.'); } catch (error) { if (error instanceof HubError) throw error; }
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try { fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { try { fs.unlinkSync(temporary); } catch { /* Renamed. */ } }
}

export class DeviceSync {
  readonly machine: Machine;
  private syncing = false; private error: string | null = null; private identityError: string | null = null;
  /** The sync folder whose sub-folders were last made, and when (and for which folder) this computer's usage was last gathered. */
  private prepared: string | null = null; private usageChecked = { at: 0, folder: '' };
  /** Another sync folder of the same Drive that other computers use instead of this one (see `lookElsewhere`). */
  private elsewhere: NonNullable<DeviceSyncStatus['elsewhere']> | null = null; private elsewhereChecked = { at: 0, folder: '' };
  private computers = new Map<string, SyncedComputer>();
  private remoteUsage = new Map<string, { mtime: number; records: UsageRecord[] }>();
  private remoteDays = new Map<string, { mtime: number; machine: Machine; updatedAt: string; value: z.infer<typeof dayDocument>['value'] }>(); private dayPublished = { at: 0, folder: '', digest: '' };
  /** This computer's totals today (main.ts: DayUsage.totals), published for the other computers' Today; null publishes nothing. */
  dayTotals: () => DayUsage | null = () => null;
  private remoteProjects = new Map<string, { mtime: number; projects: SyncedProject[] }>(); private projectsHash = ''; private remotes = new Map<string, { repository: string | null; at: number }>(); private looking = new Map<string, Promise<void>>();
  private addresses = new Map<string, { id: string; name: string; url: string | null }>();
  /** This computer's phone remote address on the tailnet, when it has one; other computers link to it there. */
  advertise: () => string | null = () => null;
  /** Custom agents, once their store is open (main.ts); without it they are not synced. */
  agents: SyncedAgents | null = null;
  constructor(private root: string, private preferences: () => HubPreferences, private savePreferences: (preferences: HubPreferences) => void, private rules: RulesService, private localUsage: () => UsageRecord[] | null) {
    // Shared rules synced from another computer wait for approval (rules.ts pending): where they came from.
    rules.syncedFrom = () => this.rulesFrom();
    const name = (os.hostname() || 'This computer').slice(0, 100);
    // A damaged identity file must not stop the rest of the hub: keep the file, report it, and leave sync off. A
    // stand-in identity would publish this computer's history a second time under another name.
    let existing: Machine | null = null;
    try { existing = load(root, 'machine.json', machineSchema.nullable(), null); }
    catch { this.identityError = 'This computer’s sync identity (machine.json) could not be read, so sync between computers is paused. Remove that file to start a new identity.'; }
    this.machine = existing ?? { id: randomUUID(), name };
    if (!existing && !this.identityError) save(root, 'machine.json', this.machine);
  }
  private state(): State { return load(this.root, 'device-sync.json', stateSchema.nullable(), null) ?? structuredClone(EMPTY); }
  private folder() {
    const preferences = this.preferences(); if (!preferences.syncDevices) return null;
    // Say why instead of skipping sync quietly (a Windows path on a Mac never syncs).
    const problem = driveFolderProblem(preferences.driveDirectory); if (problem) throw new HubError('DRIVE_FOLDER', problem);
    if (this.identityError) throw new HubError('SYNC_IDENTITY', this.identityError);
    let drive: string; try { drive = fs.realpathSync(preferences.driveDirectory); if (!fs.statSync(drive).isDirectory()) return null; } catch { return null; }
    const folder = path.join(drive, SYNC_FOLDER);
    // Every tick is a call on the Drive volume: the sub-folders are made once, and afterwards only looked at (lstat sees a
    // link or junction as no folder). One that went, or became a link, sends the tick through the full check below.
    const subs = ['', 'templates', 'usage', 'computers', 'agents', 'projects'];
    if (this.prepared === folder && subs.every((sub) => { try { return fs.lstatSync(path.join(folder, sub)).isDirectory(); } catch { return false; } })) return folder;
    for (const sub of subs) { const target = path.join(folder, sub); fs.mkdirSync(target, { recursive: true, mode: 0o700 }); if (fs.lstatSync(target).isSymbolicLink()) throw new HubError('SYNC_PATH', 'The sync folder must not be a link.'); }
    this.prepared = folder; return folder;
  }
  private value<D extends SyncedDocument>(document: D): SyncedValue[D] {
    if (document === 'rules') return { content: this.rules.content() } as SyncedValue[D];
    const preferences = this.preferences(); const value: Record<string, unknown> = {};
    for (const key of PORTABLE) if (preferences[key] !== undefined) value[key] = preferences[key];
    return settingsSchema.parse(value) as SyncedValue[D];
  }
  private apply(document: SyncedDocument, held: Held, state: State) {
    if (document === 'rules') { this.rules.adopt((held.value as SyncedValue['rules']).content); state.rulesFrom = { name: held.machine.name, at: held.updatedAt }; return; }
    // Optional settings the other computer left unset go back to their defaults here too.
    this.savePreferences({ ...this.preferences(), terminalWebGL: undefined, automaticMemory: undefined, ...(held.value as SyncedValue['settings']) });
  }
  private publish(folder: string, document: SyncedDocument, value: unknown, history: string[]) { writeJson(path.join(folder, document + '.json'), { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value, history }); }
  /** A first sync on a computer that never changed the item takes the other computer's version instead of a conflict. */
  private untouched(document: SyncedDocument, value: unknown) {
    if (document === 'rules') return !(value as SyncedValue['rules']).content.trim();
    const settings = value as SyncedValue['settings'];
    return !settings.prices.length && settings.terminalFontSize === 13 && !settings.terminalWebGL && settings.automaticMemory !== false;
  }
  private reconcile(folder: string, document: SyncedDocument, state: State) {
    const local = this.value(document); const localHash = digest(local);
    const remote = readJson<Held>(path.join(folder, document + '.json'), document === 'rules' ? rulesDocument : settingsDocument);
    if (remote) this.seen(remote.machine, remote.updatedAt);
    const settled = (hash: string, lineage: string[]) => { state.base[document] = hash; state.lineage[document] = lineage; delete state.pending[document]; };
    const publish = (lineage: string[]) => { this.publish(folder, document, local, lineage); if (document === 'rules') state.rulesFrom = null; settled(localHash, lineage); };
    if (!remote) return publish(extend(state.lineage[document], localHash));
    const remoteHash = digest(remote.value); const base = state.base[document];
    if (remoteHash === localHash) return settled(localHash, remote.history);
    // Only this computer changed it since the last sync.
    if (base === remoteHash) return publish(extend(remote.history, localHash));
    // Only the other computer changed it, building on what this computer last synced (or this computer never changed it).
    if ((localHash === base && remote.history.includes(base)) || (base === null && this.untouched(document, local))) { this.apply(document, remote, state); return settled(remoteHash, remote.history); }
    // Both changed, or the other version does not descend from this one: hold it for the person to choose.
    (state.pending as Record<SyncedDocument, Held>)[document] = remote;
  }
  private templates(folder: string, state: State) {
    const local = load(this.root, 'project-templates.json', z.array(templateSchema).max(50), []) as ProjectTemplate[];
    const directory = path.join(folder, 'templates'); const remote = new Map<string, ProjectTemplate>(); const present = new Set<string>(); const removed = new Set<string>(); let unreadable = 0;
    for (const name of fs.readdirSync(directory)) {
      // `<id>.removed`: a template a computer deleted (older versions ignore the name).
      const marker = /^([0-9a-f-]{36})\.removed$/.exec(name); if (marker) { removed.add(marker[1]); continue; }
      if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
      const id = name.slice(0, 36); present.add(id);
      // A shared file that cannot be read (half-synced, damaged) still counts as present: it is never taken as a deletion.
      try { const item = readJson(path.join(directory, name), templateSchema) as ProjectTemplate | null; if (item && item.id === id) remote.set(id, item); else unreadable++; } catch { unreadable++; }
    }
    // Deleting a template here always saves the file (empty when none is left), so a missing file is lost data (removed by
    // hand, a restore without it), not deletions: start a new baseline, which takes the shared templates back.
    if (state.folder !== folder || !fs.existsSync(path.join(this.root, 'project-templates.json'))) { state.folder = folder; state.templates = []; }
    const known = new Set(state.templates); const localIds = new Set(local.map((item) => item.id));
    // Removed here since the last sync: remove it for every computer, leaving a marker so the others can tell a deletion
    // (even of their only template) from a lost folder.
    for (const id of known) if (!localIds.has(id) && present.has(id)) { writeJson(path.join(directory, id + '.removed'), { version: 1, machine: this.machine, removedAt: new Date().toISOString() }); fs.unlinkSync(path.join(directory, id + '.json')); present.delete(id); remote.delete(id); removed.add(id); }
    // Removed on another computer, or new there. When every template this computer last synced is missing at once, with no
    // marker saying it was deleted, the folder itself is the likelier cause (Drive signed in to another account, still
    // downloading after a reinstall, the folder moved and recreated empty): keep this computer's templates, and write them
    // back, rather than delete them all.
    const folderLost = known.size > 0 && ![...known].some((id) => present.has(id) || removed.has(id));
    let next = folderLost ? local : local.filter((item) => (!known.has(item.id) || present.has(item.id)) && !(removed.has(item.id) && !present.has(item.id)));
    for (const item of remote.values()) if (!next.some((other) => other.id === item.id) && next.length < 50) next = [...next, portable(item)];
    // New here, or a shared copy that could not be read: this computer's copy is written (templates never change once saved).
    for (const item of next) if (!remote.has(item.id)) writeJson(path.join(directory, item.id + '.json'), item);
    if (next.length !== local.length || next.some((item, index) => item.id !== local[index].id)) save(this.root, 'project-templates.json', next);
    state.templates = next.map((item) => item.id);
    if (unreadable) throw new HubError('SYNC_FILE', `${unreadable} shared template file${unreadable === 1 ? '' : 's'} could not be read; copies on this computer were kept.`);
  }
  /**
   * Custom agents, one file each (`agents/<id>.json`), merged against the hash last synced: a change on one side is
   * taken; when both sides changed, a change wins over a removal and otherwise the newer one wins (the replaced definition
   * stays in this computer's configuration backups). A definition taken from another computer is written unconfirmed, so
   * it is Off here until the person turns it on. A file that is missing or can't be read is never taken as a removal.
   */
  private syncAgents(folder: string, state: State) {
    const store = this.agents; if (!store) return;
    const directory = path.join(folder, 'agents'); const remote = new Map<string, z.infer<typeof agentDocument>>(); const present = new Set<string>(); let unreadable = 0;
    for (const name of fs.readdirSync(directory)) {
      const id = /^(.+)\.json$/.exec(name)?.[1]; if (!id || !AGENT_ID.test(id)) continue; present.add(id);
      try { const document = readJson(path.join(directory, name), agentDocument); if (document && (document.value === null || document.value.id === id)) { remote.set(id, document); this.seen(document.machine, document.updatedAt); } else unreadable++; } catch { unreadable++; }
    }
    if (state.agents.folder !== folder) state.agents = { folder, base: {} };
    const base = state.agents.base; const local = store.definitions();
    const publish = (id: string, value: AgentDefinition | null) => writeJson(path.join(directory, id + '.json'), { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value });
    for (const id of new Set([...local.keys(), ...present, ...Object.keys(base)])) {
      const mine = local.get(id); const theirs = remote.get(id);
      // Not valid here, or unreadable there (half-synced, or from a newer Trace): left as it is on both sides.
      if (mine === null || (present.has(id) && !theirs)) continue;
      const settle = (hash: string | null) => { if (hash) base[id] = hash; else delete base[id]; };
      const ours = mine ? digest(mine) : null;
      // No shared file (a new agent, or a folder that lost it): this computer's definition is shared again.
      if (!theirs) { if (mine) publish(id, mine); settle(ours); continue; }
      const shared = theirs.value ? digest(theirs.value) : null; const last = base[id] ?? null;
      if (ours === shared) { settle(ours); continue; }
      const take = () => {
        if (theirs.value) { if (!store.receive(theirs.value, theirs.machine.name)) return; } else store.remove(id);
        settle(shared);
      };
      const give = () => { publish(id, mine ?? null); settle(ours); };
      if (shared === last) give(); else if (ours === last) take();
      else if (!mine) take(); else if (!theirs.value) give();
      else if (Date.parse(theirs.updatedAt) > store.modifiedAt(id)) take(); else give();
    }
    if (unreadable) throw new HubError('SYNC_FILE', `${unreadable} shared agent definition${unreadable === 1 ? '' : 's'} could not be read; this computer's copies were kept.`);
  }
  /**
   * This computer's recent projects that have a GitHub remote. Each origin is read in the background (git remote get-url
   * origin: a slow or unreachable folder must not hold up the app) and kept; a project shows from the sync after it is
   * read. One without a GitHub origin is read again after a while, so an origin added later is shared without a restart.
   */
  private localProjects(): { name: string; repository: string }[] {
    const out: { name: string; repository: string }[] = [];
    for (const directory of this.preferences().recentProjects ?? []) {
      const known = this.remotes.get(directory);
      if ((!known || (!known.repository && Date.now() - known.at >= REMOTE_AGAIN)) && !this.looking.has(directory)) this.looking.set(directory, new Promise<void>((resolve) => {
        execFile('git', ['-C', directory, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 3000, windowsHide: true }, (error, stdout) => { this.remotes.set(directory, { repository: error ? null : githubRepository(stdout), at: Date.now() }); this.looking.delete(directory); resolve(); });
      }));
      const repository = known?.repository; if (repository && !out.some((item) => item.repository === repository)) out.push({ name: path.basename(directory) || repository, repository });
    }
    return out;
  }
  /** Resolves once the origins being read are known (tests). */
  remotesRead() { return Promise.all(this.looking.values()).then(() => undefined); }
  /** Each computer writes its own projects file, as with usage, so two computers never conflict over the list. */
  private projects(folder: string) {
    const own = path.join(folder, 'projects', this.machine.id + '.json'); const projects = this.localProjects(); const hash = digest([folder, this.machine, projects]);
    // Origins still being read: a file already there waits for them rather than being written short (offers would vanish).
    if ((hash !== this.projectsHash || !fs.existsSync(own)) && !(this.looking.size && fs.existsSync(own))) { writeJson(own, { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value: projects }); this.projectsHash = hash; }
    const directory = path.join(folder, 'projects'); const present = new Set<string>();
    for (const name of fs.readdirSync(directory)) {
      const match = /^([0-9a-f-]{36})\.json$/.exec(name); if (!match || match[1] === this.machine.id) continue;
      present.add(match[1]); const file = path.join(directory, name);
      try {
        const mtime = fs.statSync(file).mtimeMs; if (this.remoteProjects.get(match[1])?.mtime === mtime) continue;
        const document = readJson(file, projectsDocument); if (!document || document.machine.id !== match[1]) continue;
        this.remoteProjects.set(match[1], { mtime, projects: document.value.map((project) => ({ ...project, machine: document.machine.name })) });
      } catch { /* Another computer's unreadable projects file is skipped until it is rewritten. */ }
    }
    for (const id of this.remoteProjects.keys()) if (!present.has(id)) this.remoteProjects.delete(id);
  }
  /** The other computers' projects that this one has not opened (by repository), newest computer's first, each once. */
  async syncedProjects(): Promise<SyncedProject[]> {
    // Sync turned off: what was read before is not offered.
    try { if (!this.preferences().syncDevices) return []; } catch { return []; }
    // This computer's origins known first: a project open here is not offered while its origin is still being read.
    this.localProjects(); await this.remotesRead();
    const here = new Set(this.localProjects().map((item) => item.repository.toLowerCase())); const out: SyncedProject[] = [];
    for (const { projects } of this.remoteProjects.values()) for (const project of projects) if (!here.has(project.repository.toLowerCase()) && !out.some((item) => item.repository.toLowerCase() === project.repository.toLowerCase())) out.push(project);
    return out;
  }
  private usage(folder: string, state: State, now: boolean) {
    const own = path.join(folder, 'usage', this.machine.id + '.json');
    // Rebuilding every run's totals takes tens of milliseconds, and while an agent works they change on every tick: gather
    // and publish them every few minutes (at once for Sync now, a new Drive folder or a deleted usage file), not each tick.
    // No usage store here (usage.db could not be opened): nothing is published, so the files other computers read keep this one's history.
    const all = now || this.usageChecked.folder !== folder || Date.now() - this.usageChecked.at >= USAGE_EVERY || !fs.existsSync(own) ? this.localUsage() : null;
    if (all) {
      const local = all.filter((record) => !record.machine).slice(0, 2000);
      const records = local.flatMap(({ days: _days, ...record }) => { const parsed = usageSchema.safeParse(record); return parsed.success ? [parsed.data] : []; });
      for (const [suffix, side] of Object.entries(SIDE_USAGE)) {
        const kept = local.flatMap(({ days: _days, ...record }) => { const parsed = side.schema.safeParse(record); return parsed.success ? [parsed.data] : []; });
        const file = path.join(folder, 'usage', `${this.machine.id}.${suffix}.json`);
        if (kept.length || fs.existsSync(file)) { let current: unknown = null; try { current = readJson(file, side.document)?.value ?? null; } catch { /* Rewritten below. */ }
          if (digest(current) !== digest(kept)) writeJson(file, { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value: kept }); }
      }
      // The cache names the folder too, so a new Drive folder (or a deleted usage file) gets this computer's history again.
      const hash = digest([folder, records]);
      // With no record of the last publish (a lost device-sync.json), a file that already holds these records is kept.
      if (state.usage === null) try { const current = readJson(own, usageDocument); if (current && digest(current.machine) === digest(this.machine) && digest(current.value) === digest(records)) state.usage = hash; } catch { /* Rewritten below. */ }
      if (hash !== state.usage || !fs.existsSync(own)) { writeJson(own, { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value: records }); state.usage = hash; }
      this.usageChecked = { at: Date.now(), folder };
    }
    const directory = path.join(folder, 'usage'); const present = new Set<string>();
    for (const name of fs.readdirSync(directory)) {
      const match = /^([0-9a-f-]{36})(?:\.(gemini|hermes))?\.json$/.exec(name); if (!match || match[1] === this.machine.id) continue;
      present.add(name); const file = path.join(directory, name);
      try {
        const mtime = fs.statSync(file).mtimeMs; if (this.remoteUsage.get(name)?.mtime === mtime) continue;
        const document = match[2] ? readJson(file, SIDE_USAGE[match[2] as keyof typeof SIDE_USAGE].document) : readJson(file, usageDocument); if (!document || document.machine.id !== match[1]) continue;
        this.seen(document.machine, document.updatedAt);
        this.remoteUsage.set(name, { mtime, records: (document.value as UsageRecord[]).map((record) => ({ ...record, machine: document.machine.name })) });
      } catch { /* Another computer's unreadable usage file is skipped until it is rewritten. */ }
    }
    for (const id of this.remoteUsage.keys()) if (!present.has(id)) this.remoteUsage.delete(id);
  }
  /** Publishes this computer's day total when it changed, and reads the other computers' (see dayDocument). */
  private day(folder: string, now: boolean) {
    const directory = path.join(folder, 'usage'); const own = path.join(directory, this.machine.id + '.days.json');
    let totals: DayUsage | null = null; try { totals = this.dayTotals(); } catch { /* Nothing is published this time. */ }
    // Only a finished read: a long day's first pass would give the other computers too small a number.
    if (totals?.complete) {
      const value = { day: totals.day, tokens: totals.claude + totals.codex + (totals.gemini ?? 0) + (totals.hermes ?? 0), cost: totals.cost }; const hash = digest([folder, value]);
      const due = now || this.dayPublished.folder !== folder || Date.now() - this.dayPublished.at >= DAY_EVERY;
      if (due && (hash !== this.dayPublished.digest || !fs.existsSync(own))) { writeJson(own, { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value }); this.dayPublished = { at: Date.now(), folder, digest: hash }; }
    }
    const present = new Set<string>();
    for (const name of fs.readdirSync(directory)) {
      const match = /^([0-9a-f-]{36})\.days\.json$/.exec(name); if (!match || match[1] === this.machine.id) continue;
      present.add(name); const file = path.join(directory, name);
      try {
        const mtime = fs.statSync(file).mtimeMs; if (this.remoteDays.get(name)?.mtime === mtime) continue;
        const document = readJson(file, dayDocument); if (!document || document.machine.id !== match[1]) continue;
        this.remoteDays.set(name, { mtime, machine: document.machine, updatedAt: document.updatedAt, value: document.value });
      } catch { /* Another computer's unreadable day file is skipped until it is rewritten. */ }
    }
    for (const name of this.remoteDays.keys()) if (!present.has(name)) this.remoteDays.delete(name);
  }
  /**
   * The other computers' totals on `day` (this computer's local day, matched by its date: a computer in another time zone
   * counts its own day), as of their last publish. A computer that has not published since its midnight is not counted.
   */
  otherDays(day: string): DayElsewhere[] {
    try { if (!this.preferences().syncDevices) return []; } catch { return []; }
    return [...this.remoteDays.values()].filter((item) => item.value.day === day).map((item) => ({ machine: item.machine.name, tokens: item.value.tokens, cost: item.value.cost, updatedAt: item.updatedAt }));
  }
  /**
   * Two computers set to different folders of the same Drive each sync into their own `AI-Coding-Hub-Sync`, and nothing
   * says so: each sees the other's old files and its own new ones (a PC on `My Drive` and a Mac on `My Drive/Coding Hub`
   * shared no usage for three weeks, 2026-11-22). So the folder above this Drive folder and the folders in it are looked
   * at, every few minutes: a computer whose newest usage file is in one of those, not here, syncs there.
   */
  private lookElsewhere(folder: string, now: boolean, state: State) {
    if (!now && this.elsewhereChecked.folder === folder && Date.now() - this.elsewhereChecked.at < USAGE_EVERY) return;
    this.elsewhereChecked = { at: Date.now(), folder }; this.elsewhere = null;
    const drive = path.dirname(folder); const outer = path.join(path.dirname(drive), SYNC_FOLDER); const candidates = outer === folder ? [] : [outer];
    try { for (const entry of fs.readdirSync(drive, { withFileTypes: true })) if (candidates.length < 50 && entry.isDirectory() && entry.name !== SYNC_FOLDER) candidates.push(path.join(drive, entry.name, SYNC_FOLDER)); } catch { /* Only the folder above is looked at. */ }
    /** When each computer last published its usage into a sync folder. */
    const published = (sync: string) => {
      const found = new Map<string, number>(); let names: string[] = []; try { names = fs.readdirSync(path.join(sync, 'usage')); } catch { return found; }
      for (const name of names) { const match = /^([0-9a-f-]{36})\.json$/.exec(name); if (!match) continue; try { const stat = fs.lstatSync(path.join(sync, 'usage', name)); if (stat.isFile()) found.set(match[1], stat.mtimeMs); } catch { /* Gone meanwhile. */ } }
      return found;
    };
    const here = published(folder);
    for (const other of candidates) {
      const there = published(other); const moved = [...there].filter(([id, at]) => id !== this.machine.id && at > (here.get(id) ?? 0)).map(([id]) => id); if (!moved.length) continue;
      const stayed = [...here].filter(([id, at]) => id === this.machine.id || at >= (there.get(id) ?? 0)).length;
      const computers = moved.map((id) => { try { return readJson(path.join(other, 'computers', id + '.json'), addressDocument)?.machine.name ?? 'Another computer'; } catch { return 'Another computer'; } });
      // More computers there than here: this one moves. As many: the one in the inner folder moves, so both agree.
      const found = { directory: path.dirname(other), computers, switchHere: moved.length > stayed || (moved.length === stayed && other === outer) };
      if (!this.elsewhere || computers.length > this.elsewhere.computers.length) this.elsewhere = found;
    }
    // The computer that should move does, by itself, and says so (the person's choice, 2026-11-22: before, a button).
    // Once per folder: a person who moves back is not moved again, and two computers that each moved cannot keep swapping.
    const target = this.elsewhere;
    if (target?.switchHere && state.moved?.to !== target.directory) {
      const preferences = this.preferences(); const from = preferences.driveDirectory;
      this.savePreferences({ ...preferences, driveDirectory: target.directory });
      state.moved = { from, to: target.directory, computers: target.computers, at: new Date().toISOString() }; this.elsewhere = null; this.elsewhereChecked = { at: 0, folder: '' };
      try { this.onJoined(state.moved); } catch { /* Telling the person must not stop the sync. */ }
    }
  }
  /** Told when this computer's Drive folder was moved to join the others. */
  onJoined: (moved: { from: string; to: string; computers: string[]; at: string }) => void = () => {};
  /**
   * Each computer writes where its phone remote can be reached (an address on the person's tailnet, never a key) and
   * reads where the others can, so Settings → Other computers can offer to link them.
   */
  private addressBook(folder: string) {
    const own = path.join(folder, 'computers', this.machine.id + '.json'); const url = this.advertise();
    // This computer's own unreadable record is rewritten, as if it were not there.
    let current: z.infer<typeof addressDocument> | null = null; try { current = readJson(own, addressDocument); } catch { /* Rewritten below. */ }
    if (!current || current.value.url !== url || current.machine.name !== this.machine.name) writeJson(own, { version: 1, machine: this.machine, updatedAt: new Date().toISOString(), value: { url } });
    this.addresses.clear();
    for (const name of fs.readdirSync(path.join(folder, 'computers'))) {
      if (!/^[0-9a-f-]{36}\.json$/.test(name) || name === this.machine.id + '.json') continue;
      try { const document = readJson(path.join(folder, 'computers', name), addressDocument); if (document && name === document.machine.id + '.json') { this.addresses.set(document.machine.id, { id: document.machine.id, name: document.machine.name, url: document.value.url }); this.seen(document.machine, document.updatedAt); } }
      catch { /* An unreadable record is skipped; the others still link. */ }
    }
  }
  /** Other computers in the sync folder and their remote addresses, as of the last sync. */
  advertised() { return [...this.addresses.values()]; }
  private seen(machine: Machine, updatedAt: string) { if (machine.id !== this.machine.id) this.computers.set(machine.id, { id: machine.id, name: machine.name, updatedAt }); }
  /** Usage recorded on the other computers, labelled with each computer's name. */
  otherUsage(): UsageRecord[] {
    try { if (!this.preferences().syncDevices) return []; } catch { return []; }
    // A run can appear twice (for example a backup restored here republishes it under this computer's new identity): keep one.
    const seen = new Set<string>();
    return [...this.remoteUsage.values()].flatMap((item) => item.records).filter((record) => !seen.has(record.runId) && Boolean(seen.add(record.runId)));
  }
  /** `now`: the person asked (Sync now), so this computer's usage is published at once rather than on its few-minute cadence. */
  /**
   * Reads what a sync is about to read, without holding the app: sync() reads the Drive folder synchronously, and a Drive
   * that fetches a file first or answers slowly held the whole app meanwhile (2.8 s on the owner's Mac, 2026-12-26). After
   * this the files are on the computer. Nothing is kept or judged here, and what cannot be read is sync()'s to report.
   */
  async warm(): Promise<void> {
    let preferences: HubPreferences; try { preferences = this.preferences(); } catch { return; } if (!preferences.syncDevices || !preferences.driveDirectory) return;
    let left = 500;
    const read = async (folder: string, deeper: boolean): Promise<void> => {
      for (const entry of await fs.promises.readdir(folder, { withFileTypes: true })) {
        const file = path.join(folder, entry.name); if (entry.isDirectory()) { if (deeper) await read(file, false).catch(() => {}); continue; }
        if (!entry.isFile() || left-- <= 0) continue; try { if ((await fs.promises.stat(file)).size <= 4 * 1024 * 1024) await fs.promises.readFile(file); } catch { /* Gone meanwhile. */ }
      }
    };
    await read(path.join(preferences.driveDirectory, SYNC_FOLDER), true).catch(() => { /* Not there yet: sync() makes it. */ });
  }
  sync(now = false) {
    if (this.syncing) return this.status();
    let folder: string | null; try { folder = this.folder(); } catch (error) { this.error = (error as Error).message; return this.status(); }
    if (!folder) return this.status();
    this.syncing = true; this.error = null;
    try {
      const state = this.state();
      // Each part runs even when another fails, so one unreadable file does not stop the rest from syncing.
      for (const step of [() => this.reconcile(folder, 'settings', state), () => this.reconcile(folder, 'rules', state), () => this.templates(folder, state), () => this.syncAgents(folder, state), () => this.usage(folder, state, now), () => this.day(folder, now), () => this.projects(folder), () => this.addressBook(folder), () => this.lookElsewhere(folder, now, state)]) {
        try { step(); } catch (error) { this.prepared = null; this.error ??= error instanceof HubError ? error.message : 'Part of the sync failed. It will retry.'; }
      }
      state.lastSync = new Date().toISOString(); save(this.root, 'device-sync.json', state);
    } catch (error) { this.error = error instanceof HubError ? error.message : 'Sync failed. It will retry.'; }
    finally { this.syncing = false; }
    return this.status();
  }
  /** Settles a conflict by keeping this computer's version or taking the other computer's. */
  resolve(document: SyncedDocument, keep: 'local' | 'remote') {
    const folder = this.folder(); if (!folder) throw new HubError('SYNC_OFFLINE', 'The sync folder is unavailable. Check the Drive folder in Settings.');
    const state = this.state(); const held = state.pending[document]; if (!held) throw new HubError('SYNC_RESOLVED', 'This conflict was already settled.');
    const current = readJson<Held>(path.join(folder, document + '.json'), document === 'rules' ? rulesDocument : settingsDocument);
    if (!current || digest(current) !== digest(held)) { delete state.pending[document]; save(this.root, 'device-sync.json', state); throw new HubError('SYNC_CHANGED', 'The other computer changed it again. Sync to review the newest version.'); }
    if (keep === 'remote') { this.apply(document, held, state); state.base[document] = digest(held.value); state.lineage[document] = held.history; }
    else {
      // This computer's version is published as a successor of the other one, so the other computer takes it without asking.
      const local = this.value(document); const lineage = extend(held.history, digest(local)); this.publish(folder, document, local, lineage);
      state.base[document] = digest(local); state.lineage[document] = lineage; if (document === 'rules') state.rulesFrom = null;
    }
    delete state.pending[document]; save(this.root, 'device-sync.json', state);
    return this.status();
  }
  /** Where the saved rules text came from, while it is another computer's (shared rules' approval, rules.ts pending); throws when unreadable. */
  rulesFrom() { return this.state().rulesFrom; }
  status(): DeviceSyncStatus {
    let preferences: HubPreferences; try { preferences = this.preferences(); } catch (error) { preferences = { ...DEFAULT_PREFERENCES, syncDevices: false }; this.error ??= (error as Error).message; }
    let state: State; try { state = this.state(); } catch (error) { state = structuredClone(EMPTY); this.error ??= (error as Error).message; }
    const problem = preferences.syncDevices ? driveFolderProblem(preferences.driveDirectory) : null; const connected = Boolean(preferences.syncDevices) && !problem;
    const conflicts = (['settings', 'rules'] as const).flatMap((document) => { const held = state.pending[document]; return held ? [{ document, from: held.machine.name, at: held.updatedAt }] : []; });
    return { enabled: Boolean(preferences.syncDevices), connected, machine: this.machine, lastSync: state.lastSync, error: problem ?? this.error ?? (preferences.syncDevices ? this.identityError : null), computers: [...this.computers.values()].sort((a, b) => a.name.localeCompare(b.name)), conflicts, rulesFrom: state.rulesFrom, elsewhere: connected ? this.elsewhere : null,
      // Shown while this computer is still on the folder it was moved to.
      joined: state.moved && state.moved.to === preferences.driveDirectory ? { directory: state.moved.to, from: state.moved.from, computers: state.moved.computers, at: state.moved.at } : null };
  }
}
