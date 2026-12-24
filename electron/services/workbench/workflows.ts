import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { legacyWorkspaceSchema, savedWorkspaceSchema } from '../../../shared/schemas';
import { migrateWorkspace } from '../../../shared/workspace-migration';
import type { ConversationLabel, ProjectTemplate, SearchHit, SearchResults } from '../../../shared/productivity';
import type { SavedWorkspace } from '../../../shared/types';
import type { NativeSessions } from './native-sessions';
import type { Verification } from './verification';
import type { RulesService } from '../hub/rules';
import type { WorkspaceStorage } from '../storage/workspace-storage';
import { load, save, directory } from './local-store';
import { HubError } from '../cli/engine-adapter';
import { isAgentConfig } from '../../../shared/types';
const label = z.object({ key: z.string().min(1).max(200), name: z.string().trim().min(1).max(100), pinned: z.boolean() }).strict();
const check = z.object({ name: z.string().trim().min(1).max(100), steps: z.array(z.object({ label: z.string().trim().min(1).max(60), tool: z.enum(['npm','pnpm','yarn','python','cargo','go','dotnet']), args: z.array(z.string().max(500).refine((value) => !value.includes('\0'))).min(1).max(30) }).strict()).min(1).max(8), timeoutSeconds: z.number().int().min(5).max(300) }).strict();
export const templateSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(100), description: z.string().max(1000), workspace: savedWorkspaceSchema, rules: z.string().max(50000), checks: z.array(check).max(20), createdAt: z.iso.datetime() }).strict();
/** Templates as saved: one from 1.20 can hold hidden Gemini Round Table seats, which are dropped when it is applied. */
const storedTemplateSchema = templateSchema.extend({ workspace: legacyWorkspaceSchema });
const schema = z.discriminatedUnion('action', [
 z.object({ action: z.literal('flow-conversations') }).strict(), label.extend({ action: z.literal('flow-conversation-save') }).strict(),
 z.object({ action: z.literal('flow-failures') }).strict(),
 z.object({ action: z.literal('flow-search'), query: z.string().trim().min(2).max(200), directory: z.string().max(4096).nullable(), includeOutput: z.boolean() }).strict(),
 z.object({ action: z.literal('flow-templates') }).strict(),
 z.object({ action: z.literal('flow-template-save'), name: templateSchema.shape.name, description: templateSchema.shape.description, workspace: savedWorkspaceSchema, includeRules: z.boolean(), includeChecks: z.boolean() }).strict(),
 z.object({ action: z.literal('flow-template-apply'), id: z.uuid(), directory: z.string().max(4096), applyRules: z.boolean(), applyChecks: z.boolean() }).strict(),
 z.object({ action: z.literal('flow-template-delete'), id: z.uuid() }).strict(),
]);
/**
 * A template keeps a Round Table's seats and settings, not its work: the task, plan, review record and waiting message
 * belong to the project it was saved from, and so do the seats' catch-up notes. Nor does it keep "Everyone does their
 * part": the seats' copies belong to that project too, so the applied table starts with one agent doing the work.
 */
function tableShape(workspace: SavedWorkspace) {
 for (const session of workspace.sessions) if (session.roundTable) { const { chain: _chain, findings: _findings, waiting: _waiting, waitingImages: _images, missed: _missed, work: _work, folder: _folder, ...table } = session.roundTable; session.roundTable = table; }
}
export class Workflows {
 private busy = false;
 get running() { return this.busy; }
 constructor(private root: string, private native: NativeSessions, private verification: Verification, private rules: RulesService, private storage: WorkspaceStorage, private confirm: (title: string, detail: string) => Promise<boolean>) {}
 labels(): ConversationLabel[] { return load(this.root, 'conversation-labels.json', z.array(label).max(500), []); }
 templates(): ProjectTemplate[] { return load(this.root, 'project-templates.json', z.array(storedTemplateSchema).max(50), []) as ProjectTemplate[]; }
 async execute(input: unknown) {
  const request = schema.parse(input);
  if (request.action === 'flow-conversations') return this.labels();
  if (request.action === 'flow-conversation-save') {
   if (!(await this.native.list()).some((item) => item.key === request.key)) throw new HubError('CONVERSATION_MISSING', 'Refresh native conversations before saving this reference.');
   const labels = this.labels(); const value = { key: request.key, name: request.name, pinned: request.pinned };
   if (labels.length >= 500 && !labels.some((item) => item.key === request.key)) throw new HubError('CONVERSATION_LIMIT', 'Up to 500 conversation labels are supported.');
   save(this.root, 'conversation-labels.json', [...labels.filter((item) => item.key !== request.key), value]); return value;
  }
  if (request.action === 'flow-failures') return this.storage.history().filter((run) => run.status !== 'running' && run.exitCode !== null && run.exitCode !== 0).slice(0, 20).map((run) => ({ ...run, diagnostic: this.log(run.runId).slice(-2000) }));
  if (request.action === 'flow-search') return this.search(request.query, request.directory, request.includeOutput);
  const templates = this.templates();
  if (request.action === 'flow-templates') return templates;
  if (request.action === 'flow-template-delete') { save(this.root, 'project-templates.json', templates.filter((item) => item.id !== request.id)); return null; }
  if (request.action === 'flow-template-save') {
   if (templates.length >= 50) throw new HubError('TEMPLATE_LIMIT', 'Up to 50 templates are supported.');
   const workspace = structuredClone(request.workspace);
   for (const session of workspace.sessions) { if (isAgentConfig(session.config)) delete session.config.resumeId; delete session.preparedRequest; }
   tableShape(workspace);
   const value: ProjectTemplate = { id: randomUUID(), name: request.name, description: request.description, workspace, rules: request.includeRules ? this.rules.read([]).content : '', checks: request.includeChecks ? this.verification.data().profiles.filter((profile) => profile.directory === workspace.rootDirectory).slice(0, 20).map(({ name, steps, timeoutSeconds }) => ({ name, steps, timeoutSeconds })) : [], createdAt: new Date().toISOString() };
   templateSchema.parse(value); save(this.root, 'project-templates.json', [value, ...templates]); return value;
  }
  if (this.busy) throw new HubError('TEMPLATE_BUSY', 'A template operation is already running.');
  const selected = templates.find((item) => item.id === request.id); if (!selected) throw new HubError('TEMPLATE_MISSING', 'Select an available template.');
  const cwd = directory(request.directory);
  // Checked before anything is written: a template of 1.20's Gemini seats only leaves nothing to apply.
  const workspace = migrateWorkspace(structuredClone(selected.workspace)).workspace;
  if (!workspace) throw new HubError('TEMPLATE_EMPTY', 'This template has only Gemini Round Table seats, which Trace no longer has.');
  this.busy = true;
  try {
   const instructions = this.rules.read([cwd]);
   const checks = request.applyChecks ? selected.checks : [];
   if (checks.length + this.verification.data().profiles.length > 100) throw new HubError('TEMPLATE_CHECKS', 'There is no room for these verification profiles.');
   const detail = `${selected.name}\nProject: ${cwd}\nAll template tiles will use this project. No CLI launches or checks run automatically${workspace.sessions.some((session) => session.startup) ? ': channels with a Start in order step start, in order, as soon as it is applied' : ''}.\n${request.applyRules ? 'The template’s rules become your shared rules and are applied to this project. Your other projects get them when their next channel starts.\n' + selected.rules : 'Existing shared rules are retained and applied to this project.'}\nVerification profiles: ${checks.map((item) => item.name).join(', ') || 'None'}`;
   // The workspace is built and checked before anything is written, so a template that cannot be applied changes nothing.
   workspace.rootDirectory = cwd; workspace.focusedSessionId = null;
   const ids = new Map<string, string>();
   workspace.sessions = workspace.sessions.map((session) => { const id = randomUUID(); ids.set(session.id, id); return { ...session, id, binding: session.binding.mode === 'workspace' ? { mode: 'workspace' as const } : { mode: 'independent' as const, cwd }, createdAt: new Date().toISOString() }; });
   // A Round Table's seats get new ids too (they have no tile of their own); an older template may still hold the table's work.
   tableShape(workspace);
   for (const session of workspace.sessions) if (session.roundTable) session.roundTable = { ...session.roundTable, partner: ids.get(session.roundTable.partner) ?? session.roundTable.partner, ...(session.roundTable.planner ? { planner: ids.get(session.roundTable.planner) ?? session.roundTable.planner } : {}),
     ...(session.roundTable.seats ? { seats: session.roundTable.seats.map((seat) => ({ ...seat, session: ids.get(seat.session) ?? seat.session })) } : {}), ...(session.roundTable.driverSeat ? { driverSeat: ids.get(session.roundTable.driverSeat) ?? session.roundTable.driverSeat } : {}) };
   workspace.tiles = workspace.tiles.map((tile) => ({ ...tile, sessionId: ids.get(tile.sessionId)! }));
   const checked = savedWorkspaceSchema.safeParse(workspace); if (!checked.success) throw new HubError('TEMPLATE_INVALID', `This template cannot be applied: ${checked.error.issues[0]?.message ?? 'its layout is not valid'}. Nothing was changed. Delete it and save the workspace as a template again.`);
   if (!await this.confirm('Apply project template', detail)) return null;
   if (JSON.stringify(this.templates().find((item) => item.id === selected.id)) !== JSON.stringify(selected)) throw new HubError('TEMPLATE_CHANGED', 'The template changed after review.');
   // Rules synced from another computer that wait for approval are not applied here (rules.ts adopt): its channels then say so.
   if (request.applyRules || !instructions.pending) this.rules.save(request.applyRules ? selected.rules : instructions.content, instructions.revision, instructions.targets);
   for (const item of checks) await this.verification.execute({ action: 'verification-save', ...item, directory: cwd });
   return checked.data as SavedWorkspace;
  } finally { this.busy = false; }
 }
 private log(id: string) { try { return this.storage.readLog({ runId: id }).text; } catch { return 'Recorded output is unavailable.'; } }
 /**
  * Asynchronous reads: the command menu searches after each typing pause, and a synchronous walk held the main process
  * for 0.2-0.5 s each time. The project and memory notes each have their own budget, and up to 30 places are kept for
  * memory hits, so a large project no longer hides every note.
  */
 private async search(query: string, project: string | null, output: boolean): Promise<SearchResults> {
  const needle = query.toLowerCase(); let limited = false;
  type Budget = { visited: number; bytes: number; hits: SearchHit[] };
  const budget = (): Budget => ({ visited: 0, bytes: 0, hits: [] }); const files = budget(); const memory = budget(); const rest = budget();
  const add = (into: Budget, kind: SearchHit['kind'], title: string, location: string, text: string, view: SearchHit['view'], noteId?: string) => {
   const index = text.toLowerCase().indexOf(needle); if (index < 0 && !`${title} ${location}`.toLowerCase().includes(needle)) return;
   if (into.hits.length >= 100) { limited = true; return; }
   into.hits.push({ id: randomUUID(), kind, title, location, snippet: text.slice(Math.max(0, index - 100), Math.max(0, index - 100) + 350), view, ...(noteId ? { noteId } : {}) });
  };
  const spent = (into: Budget) => into.visited >= 3000 || into.bytes >= 8 * 1024 * 1024;
  const scan = async (into: Budget, folder: string, depth: number, callback: (file: string) => Promise<void>) => {
   if (depth > 10 || spent(into)) { limited = true; return; }
   let entries: fs.Dirent[]; try { if ((await fs.promises.lstat(folder)).isSymbolicLink()) return; entries = await fs.promises.readdir(folder, { withFileTypes: true }); } catch { return; }
   for (const entry of entries) {
    if (++into.visited > 3000 || into.bytes >= 8 * 1024 * 1024) { limited = true; break; }
    if (entry.isSymbolicLink() || /^(node_modules|\.git|\.claude|\.codex|\.ssh|\.aws|\.cache|dist|dist-electron|release|vendor|target|\.venv|venv|coverage)$/i.test(entry.name) || /^(\.env|auth\.json|credentials|\.credentials|.*\.(pem|key|pfx|p12))/i.test(entry.name)) continue;
    const file = path.join(folder, entry.name); if (entry.isDirectory()) await scan(into, file, depth + 1, callback); else if (entry.isFile()) await callback(file);
   }
  };
  const read = async (into: Budget, file: string) => { try { const size = (await fs.promises.stat(file)).size; if (size > 131072 || into.bytes + size > 8 * 1024 * 1024) { limited = true; return ''; } into.bytes += size; const text = await fs.promises.readFile(file, 'utf8'); return text.includes('\0') ? '' : text; } catch { return ''; } };
  if (project) { const cwd = directory(project); await scan(files, cwd, 0, async (file) => { if (/\.(ts|tsx|js|jsx|mjs|cjs|json|md|css|html|rs|py|toml|yaml|yml|txt|go|cs)$/i.test(file)) add(files, 'file', path.basename(file), file, await read(files, file), 'files'); }); }
  await scan(memory, path.join(this.root, 'memory'), 0, async (file) => { if (!file.endsWith('.json')) return; try { const note = JSON.parse(await read(memory, file)); if (typeof note.content === 'string') add(memory, 'memory', String(note.title ?? 'Handoff'), String(note.project ?? ''), note.content, 'memory', typeof note.id === 'string' ? note.id : undefined); } catch {} });
  add(rest, 'rules', 'Shared rules', 'Canonical local document', this.rules.read([]).content, 'rules');
  if (output) for (const run of this.storage.history().slice(0, 100)) { if (rest.bytes >= 8 * 1024 * 1024) { limited = true; break; } const text = this.log(run.runId).slice(-65536); rest.bytes += Buffer.byteLength(text); add(rest, 'output', `${run.engine} · ${new Date(run.startedAt).toLocaleString()}`, run.cwd, text, 'history'); }
  const kept = files.hits.slice(0, 100 - Math.min(memory.hits.length, 30)); const hits = [...kept, ...memory.hits, ...rest.hits].slice(0, 100);
  if (hits.length < files.hits.length + memory.hits.length + rest.hits.length) limited = true;
  return { hits, limited };
 }
}
