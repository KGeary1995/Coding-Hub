import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { RemoteProject } from '../../../shared/remote';
import type { VerificationResult } from '../../../shared/workbench';
import { REMOTE_OUTPUT_LIMIT, type BackupsRequest, type ChecksRequest, type RemoteAsk, type RemoteBackupDone, type RemoteBackups, type RemoteChecks, type RemoteWorkFamily, type RepositoryRequest, type ShipStep } from '../../../shared/remote-repository';
import { HubError } from '../cli/engine-adapter';
import type { RepositoryGit } from '../repository/git';
import type { RepositoryFiles } from '../repository/filesystem';
import { DELETE_DETAIL, RESTORE_DETAIL, type Backups } from '../workbench/backups';
import type { Delivery } from '../workbench/delivery';
import { verificationDetail, type Verification } from '../workbench/verification';
import { listedFolder } from './project-folders';
import { RemoteConfirmations } from './remote-confirm';
import { SECRET_FILE_NOTE, type RemoteGuard } from './remote-guard';

/** Code of the refusal for a device that may only watch: the route answers it with 403. */
export const REMOTE_REFUSED = 'REMOTE_REFUSED';
/** Codes the route answers with 400: the request itself was wrong, not the state of this computer. */
export const BAD_REQUEST_CODES = new Set(['INVALID_REQUEST', 'FOLDER_REFUSED']);
/** Code of the refusal for a device that already has as many requests waiting here as it may: the route answers it with 429. */
export const REMOTE_BUSY = 'REMOTE_BUSY';
/** The repository and checks requests (each runs Git, reads or hashes files, or looks at the project) the computer works on at once, whoever asks; the rest wait their turn. */
const READS_AT_ONCE = 4;
/** The most one device may have running or waiting: a device that asks faster than its answers come back is refused, so it cannot fill the line for the others. */
const PER_DEVICE = 3;
/** The owner id of this host's own repository views: windows' are positive (webContents ids), so they never meet. */
const HOST_OWNER = -1;
/** How long a started run is watched for an immediate failure (busy, a tool that is not installed) before its answer goes back. */
const EARLY_MS = 400;

const folder = z.string().min(1).max(4096);
const relative = z.string().min(1).max(4096);
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const token = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.uuid();
/** The step a Ship request names, as Delivery takes its fields (delivery.ts): the same limits, so a request the window would refuse is refused here. */
const ship = [
  z.object({ step: z.enum(['stage', 'unstage']), paths: z.array(relative).min(1).max(100) }),
  z.object({ step: z.literal('commit'), message: z.string().trim().min(1).max(2000) }),
  z.object({ step: z.literal('push'), remote: z.string().min(1).max(100) }),
  z.object({ step: z.literal('pr'), title: z.string().trim().min(1).max(200), body: z.string().max(10000), base: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).max(150), draft: z.boolean() }),
] as const;
const stepSchema = z.discriminatedUnion('step', [...ship]);
const repositorySchema = z.union([
  z.object({ action: z.literal('status'), directory: folder }).strict(),
  z.object({ action: z.literal('diff'), directory: folder, path: relative, area: z.enum(['working', 'staged', 'untracked']) }).strict(),
  z.object({ action: z.literal('log'), directory: folder }).strict(),
  z.object({ action: z.literal('commit'), directory: folder, sha }).strict(),
  z.object({ action: z.literal('commit-file'), directory: folder, sha, path: relative }).strict(),
  z.object({ action: z.literal('files'), directory: folder, path: z.string().max(4096) }).strict(),
  z.object({ action: z.literal('file'), directory: folder, path: relative }).strict(),
  z.object({ action: z.literal('ship-status'), directory: folder }).strict(),
  ...['ship-ask', 'ship'].flatMap((action) => ship.map((step) => step.extend({ action: z.literal(action), directory: folder, ...(action === 'ship' ? { token } : {}) }).strict())),
]);
const checksSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(), z.object({ action: z.literal('ask'), id }).strict(),
  z.object({ action: z.literal('run'), id, token }).strict(), z.object({ action: z.literal('cancel') }).strict(),
]);
const backupsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(), z.object({ action: z.literal('create'), includeLogs: z.boolean() }).strict(),
  z.object({ action: z.literal('ask'), op: z.enum(['restore', 'delete']), id }).strict(),
  z.object({ action: z.literal('do'), op: z.enum(['restore', 'delete']), id, token }).strict(),
]);
/** Each family's request, checked: what is not exactly one of these is refused before anything reads or changes a thing. */
export function parseWork(family: RemoteWorkFamily, body: unknown): RepositoryRequest | ChecksRequest | BackupsRequest {
  const parsed = (family === 'repository' ? repositorySchema : family === 'checks' ? checksSchema : backupsSchema).safeParse(body);
  if (!parsed.success) throw new HubError('INVALID_REQUEST', 'That request is not one this computer takes.');
  return parsed.data as RepositoryRequest | ChecksRequest | BackupsRequest;
}

/** What the confirmed actions need from the rest of the app. Each is read when used: the services start after the server does. */
export interface RemoteWorkDeps {
  projects(): RemoteProject[];
  git: RepositoryGit; files: RepositoryFiles;
  delivery(): Delivery | null; verification(): Verification | null; backups(): Backups | null;
  /** Refuses (HubError) while this computer cannot take that work now: an update installing, a backup running, a delivery in progress (the window's own refusals, main.ts). */
  hold(kind: 'ship' | 'checks' | 'backup'): void;
  confirmations?: RemoteConfirmations;
  /** What no repository read may reach: folders of sign-ins and keys, and files that look like secrets (remote-guard.ts). */
  guard: RemoteGuard;
}
const SHIP_LABEL: Record<ShipStep['step'], string> = { stage: 'Stage', unstage: 'Unstage', commit: 'Commit', push: 'Push', pr: 'Open pull request' };
const unavailable = () => new HubError('WORK_UNAVAILABLE', 'This computer cannot do that right now.');
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** A recorded check with each step's output cut to what a small screen takes; the computer's window shows it all. */
const trimmed = (result: VerificationResult): VerificationResult => ({ ...result, steps: result.steps.map((step) => step.output.length > REMOTE_OUTPUT_LIMIT ? { ...step, output: step.output.slice(-REMOTE_OUTPUT_LIMIT), truncated: true } : step) });

/**
 * What a paired phone and a linked computer may do with a project's repository, its checks and this computer's backups
 * (docs/architecture.md, "Remote confirmations"). Reads and writes alike name a project by a full folder that must be one the
 * computer lists (`listedFolder`, checked here on every request, never a window's owner id or an earlier answer). A write that the
 * window confirms in a native pop-up goes in two requests through `RemoteConfirmations`: an `ask` that changes nothing and says what
 * would happen, then the same request again with its token, which the device sends once its person said yes here.
 */
export class RemoteWork {
  readonly confirmations: RemoteConfirmations;
  private reading = 0; private waiting: (() => void)[] = []; private held = new Map<string, number>();
  /** Why the last run of checks started from a remote ended without a result (it left no record), until the next one starts. */
  private failure: string | null = null;
  constructor(private deps: RemoteWorkDeps) { this.confirmations = deps.confirmations ?? new RemoteConfirmations(); }

  /** `who.device` binds a confirmation to the device that asked; `who.canRun` is the device's right to steer, judged again here whatever the route did. */
  async handle(family: RemoteWorkFamily, who: { device: string; canRun: boolean }, body: unknown): Promise<unknown> {
    if (!who.canRun) throw new HubError(REMOTE_REFUSED, 'This device can only watch. Turn on Can start and stop agents for it on the computer.');
    const request = parseWork(family, body);
    // Everything that reads a repository or the checks goes through the same line (a backup is one job at a time already: `hold`).
    if (family === 'repository') return this.slot(who.device, () => this.repository(who.device, request as RepositoryRequest));
    if (family === 'checks') return this.slot(who.device, () => this.checks(who.device, request as ChecksRequest));
    return this.backups(who.device, request as BackupsRequest);
  }

  private listed(named: string): string {
    const found = listedFolder(named, this.deps.projects());
    if ('refusal' in found) throw new HubError('FOLDER_REFUSED', found.refusal);
    const secret = this.deps.guard.folderRefusal(found.directory); if (secret) throw new HubError('FOLDER_REFUSED', secret);
    return found.directory;
  }
  private async slot<T>(device: string, work: () => Promise<T>): Promise<T> {
    const mine = this.held.get(device) ?? 0;
    if (mine >= PER_DEVICE) throw new HubError(REMOTE_BUSY, 'This computer is still working on your earlier requests. Try again in a moment.');
    this.held.set(device, mine + 1);
    try {
      while (this.reading >= READS_AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve));
      this.reading++;
      try { return await work(); } finally { this.reading--; this.waiting.shift()?.(); }
    } finally { const left = (this.held.get(device) ?? 1) - 1; if (left > 0) this.held.set(device, left); else this.held.delete(device); }
  }
  /** One view of a listed folder, opened and closed within the request (and within its slot): nothing stays open for a device to find later. */
  private async view<T>(directory: string, work: (repositoryId: string) => Promise<T>): Promise<T> {
    const context = await this.deps.files.open(HOST_OWNER, { directory });
    try { return await work(context.id); } finally { try { this.deps.files.close(HOST_OWNER, { repositoryId: context.id }); } catch { /* Already gone. */ } }
  }

  private async repository(device: string, request: RepositoryRequest) {
    const directory = this.listed(request.directory); const { git, files, guard } = this.deps;
    // A file that looks like a secret is listed by name but its content (preview, diff, a commit's file) is not sent.
    switch (request.action) {
      case 'status': return this.view(directory, (repositoryId) => git.status(HOST_OWNER, { repositoryId }));
      case 'diff': if (guard.secretPath(request.path)) return { path: request.path, area: request.area, patch: SECRET_FILE_NOTE, binary: false, truncated: false, conflicted: false };
        return this.view(directory, (repositoryId) => git.diff(HOST_OWNER, { repositoryId, path: request.path, area: request.area }));
      case 'log': return this.view(directory, (repositoryId) => git.log(HOST_OWNER, { repositoryId }));
      case 'commit': return this.view(directory, (repositoryId) => git.commit(HOST_OWNER, { repositoryId, sha: request.sha }));
      case 'commit-file': if (guard.secretPath(request.path)) return { sha: request.sha, path: request.path, patch: SECRET_FILE_NOTE, binary: false };
        return this.view(directory, (repositoryId) => git.commitFile(HOST_OWNER, { repositoryId, sha: request.sha, path: request.path }));
      case 'files': return this.view(directory, (repositoryId) => files.list(HOST_OWNER, { repositoryId, path: request.path }));
      case 'file': if (guard.secretPath(request.path)) return { path: request.path, text: SECRET_FILE_NOTE, encoding: 'utf-8', size: 0, truncated: false, binary: false };
        return this.view(directory, (repositoryId) => files.read(HOST_OWNER, { repositoryId, path: request.path }));
    }
    const delivery = this.deps.delivery(); if (!delivery) throw unavailable();
    if (request.action === 'ship-status') return delivery.inspect(directory);
    const { action, token: given, directory: _named, ...fields } = request as typeof request & { token?: string };
    const step = stepSchema.parse(fields); const inputs = { directory, ...step };
    this.deps.hold('ship');
    if (action === 'ship-ask') {
      const review = await delivery.review(deliveryRequest(step, directory, ''));
      return this.confirmations.ask(device, 'ship', inputs, { title: 'Review Git delivery', detail: `${review.directory}\n\n${review.detail}`, confirm: SHIP_LABEL[step.step] }, review.revision);
    }
    const revision = this.confirmations.take(device, 'ship', inputs, given!);
    // The revision the person reviewed: the computer refuses (DELIVERY_STALE) if the repository or its remotes moved since, before and after it checks again.
    return delivery.execute(deliveryRequest(step, directory, revision), true);
  }

  private async checks(device: string, request: ChecksRequest): Promise<RemoteChecks | RemoteAsk> {
    const verification = this.deps.verification(); if (!verification) throw unavailable();
    const profile = () => verification.data().profiles.find((item) => item.id === (request as { id: string }).id);
    if (request.action === 'cancel') { verification.cancel(); return this.listChecks(verification); }
    if (request.action === 'list') return this.listChecks(verification);
    const found = profile(); if (!found) throw new HubError('CHECK_PROFILE', 'Verification profile is unavailable.');
    this.deps.hold('checks');
    if (request.action === 'ask') {
      return this.confirmations.ask(device, 'checks', { id: request.id }, { title: 'Run trusted project commands', detail: `${found.name} — ${found.directory}\n\n${verificationDetail(found)}`, confirm: 'Run verification' }, sha256(found));
    }
    // The profile as it was when the person read it: an edit since then is not run.
    if (this.confirmations.take(device, 'checks', { id: request.id }, request.token) !== sha256(found)) throw new HubError('CHECK_CHANGED', 'The profile changed after review. Run it again.');
    this.failure = null;
    // The run goes on after the answer (a check can take minutes): the screen reads the list again while it runs.
    const started = verification.execute({ action: 'verification-run', id: request.id }, true).then(() => null, (error: unknown) => ({ error }));
    const early = await Promise.race([started, new Promise<null>((resolve) => setTimeout(() => resolve(null), EARLY_MS))]);
    if (early) throw early.error;
    void started.then((late) => { if (late) this.failure = late.error instanceof HubError ? late.error.message : 'The checks could not run.'; });
    return this.listChecks(verification);
  }
  private async listChecks(verification: Verification): Promise<RemoteChecks> {
    const data = verification.data();
    return { ...data, results: data.results.map(trimmed), fresh: await verification.freshness().catch(() => ({})), failure: this.failure };
  }

  private async backups(device: string, request: BackupsRequest): Promise<RemoteBackups | RemoteAsk | RemoteBackupDone> {
    const backups = this.deps.backups(); if (!backups) throw unavailable();
    const list = (): RemoteBackups => ({ backups: backups.list(), restartRequired: backups.restartRequired });
    if (request.action === 'list') return list();
    this.deps.hold('backup');
    if (request.action === 'create') { await backups.execute({ action: 'backup-create', includeLogs: request.includeLogs }); return list(); }
    const record = backups.list().find((item) => item.id === request.id); if (!record) throw new HubError('BACKUP_MISSING', 'That backup is no longer in the list. Refresh it.');
    const inputs = { op: request.op, id: request.id };
    if (request.action === 'ask') {
      const words = request.op === 'restore'
        ? { title: 'Review verified restore', detail: `${record.files} files · ${record.bytes} bytes · version ${record.appVersion}\n\n${RESTORE_DETAIL}`, confirm: 'Activate restored copy on restart' }
        : { title: 'Delete local backup', detail: `${new Date(record.createdAt).toLocaleString()} · ${record.files} files\n\n${DELETE_DETAIL}`, confirm: 'Delete backup' };
      return this.confirmations.ask(device, 'backups', inputs, words, sha256(record));
    }
    if (this.confirmations.take(device, 'backups', inputs, request.token) !== sha256(record)) throw new HubError('BACKUP_CHANGED', 'That backup changed after review. Ask again.');
    const result = await backups.execute({ action: request.op === 'restore' ? 'backup-restore' : 'backup-delete', id: request.id }, true);
    return { ...list(), result: result && !Array.isArray(result) ? result : null };
  }
}

/** Delivery's own request for a step (delivery.ts), for the repository's `revision` the person reviewed. */
export function deliveryRequest(step: ShipStep, directory: string, revision: string) {
  const base = { directory, revision: revision || '0'.repeat(64) };
  switch (step.step) {
    case 'stage': return { action: 'flow-git-stage' as const, ...base, paths: step.paths };
    case 'unstage': return { action: 'flow-git-unstage' as const, ...base, paths: step.paths };
    case 'commit': return { action: 'flow-git-commit' as const, ...base, message: step.message };
    case 'push': return { action: 'flow-git-push' as const, ...base, remote: step.remote };
    case 'pr': return { action: 'flow-git-pr' as const, ...base, title: step.title, body: step.body, base: step.base, draft: step.draft };
  }
}
