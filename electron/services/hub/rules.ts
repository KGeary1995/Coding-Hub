import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SharedRules, RulesTargetReference } from '../../../shared/hub';
import { HubError } from '../cli/engine-adapter';
import { keepBackup } from './file-backups';
import { gitTracks } from '../repository/git-safety';

const START = '<!-- coding-hub-rules:start -->';
const END = '<!-- coding-hub-rules:end -->';
const hash = (text: string | null) => createHash('sha256').update(text === null ? 'absent' : 'file:' + text).digest('hex');
/**
 * The revision an editor's draft is checked against: the rules text alone. The registered folders change by themselves
 * (a channel's start registers its folder, launchRules), and save() reads them afresh, so they do not invalidate a draft.
 */
const revisionOf = (content: string) => createHash('sha256').update('rules:' + content).digest('hex');
/**
 * The rules text the person approved on this computer (shared-rules-approved.json, kept in backups): made here, used with
 * Use the new rules or Save and apply. Saved text with another revision came from another computer and waits (pending).
 */
const approvedSchema = z.object({ version: z.literal(1), revision: z.string().regex(/^[0-9a-f]{64}$/).nullable(), from: z.string().min(1).max(100).optional() }).strict();
/**
 * The record a restore writes for rules from a backup made before the approval record (backups.ts): no text is approved,
 * so the restored rules wait for one approval, named as coming from the backup.
 */
export const UNAPPROVED_RECORD = { version: 1, revision: null, from: 'a restored backup' } as const;
export const APPROVED_FILE = 'shared-rules-approved.json';
/** Where synced rules came from, while they wait: device sync's rulesFrom; null when this computer made the text. */
export type SyncedFrom = () => { name: string; at: string } | null;
const stateSchema = z.object({ version: z.literal(1), content: z.string().max(60000), directories: z.array(z.string().min(1).max(4096)).max(200) }).strict();
interface FileState { file: string; text: string | null; fingerprint: string; mode: number }
/** One folder however it is spelled: Windows and macOS compare folder names without regard to letter case. */
const folderKey = (directory: string) => process.platform === 'win32' || process.platform === 'darwin' ? directory.toLowerCase() : directory;
/** The native resolver gives the spelling launches use (fs/promises realpath); the JavaScript one keeps the typed case. */
function realDirectory(input: string) { try { return fs.realpathSync.native(input); } catch { return fs.realpathSync(input); } }
/**
 * Anything at the path, or a path that cannot be checked (no permission, an unreachable share): only "not found" counts
 * as deleted. A drive that is not connected also answers "not found" for every path on it, so forget() checks that apart.
 */
function present(directory: string) { try { fs.lstatSync(directory); return true; } catch (e) { const code = (e as NodeJS.ErrnoException).code; return code !== 'ENOENT' && code !== 'ENOTDIR'; } }
/** The drive (Windows letter or share) or macOS /Volumes disk a folder is on; null where the platform has none to check. */
function volume(directory: string) {
  if (process.platform === 'win32') return path.win32.parse(directory).root || null;
  return process.platform === 'darwin' ? /^\/Volumes\/[^/]+/.exec(directory)?.[0] ?? null : null;
}

export function replaceRules(text: string, content: string): string {
  if (content.includes(START) || content.includes(END)) throw new HubError('RULES_MARKERS', 'Rules cannot contain the reserved Coding Hub section markers.');
  const start = text.indexOf(START); const end = text.indexOf(END);
  if ((start < 0) !== (end < 0) || (start >= 0 && (end < start || text.indexOf(START, start + START.length) >= 0 || text.indexOf(END, end + END.length) >= 0))) throw new HubError('RULES_SECTION', 'An instruction file contains incomplete or duplicate shared-rules markers. Repair that section before applying rules.');
  // The block takes the file's own line ending (CRLF in a Git for Windows checkout), so the file does not end up mixed.
  // Bare line breaks next to an existing block are left out of the count: older versions always wrote them bare (two in
  // front when the file had no final line break).
  const rest = start >= 0 ? text.slice(0, start).replace(/((?<!\r)\n){1,2}$/, '') + text.slice(end + END.length).replace(/^\r?\n/, '') : text; const crlf = rest.match(/\r\n/g)?.length ?? 0;
  const eol = crlf > (rest.match(/\n/g)?.length ?? 0) - crlf ? '\r\n' : '\n';
  const block = content.trim() ? `${START}\n## Shared rules for Claude Code and Codex\n\n${content}\n${END}`.replace(/\r?\n/g, eol) : '';
  if (start >= 0 && block) return text.slice(0, start).replace(/(\r?\n){1,2}$/, (breaks) => eol.repeat(breaks.split('\n').length - 1)) + block + text.slice(end + END.length).replace(/^\r?\n/, eol);
  // Removing the rules takes away what adding them put in: the blank line in front and the line break after, so a
  // file goes back to how it was (and one Trace created ends up empty, which save() then deletes).
  if (start >= 0) return text.slice(0, start).replace(/(\r?\n)\r?\n$/, '$1') + text.slice(end + END.length).replace(/^\r?\n/, '');
  return block ? text + (text && !text.endsWith('\n') ? eol : '') + (text ? eol : '') + block + eol : text;
}
/**
 * A line `@AGENTS.md` (or `@./AGENTS.md`) outside the managed block and outside code fences (Claude Code imports none
 * from a code block): Claude Code then reads AGENTS.md's rules as well.
 */
const IMPORTS = /^[ \t]*@(?:\.\/)?AGENTS\.md[ \t\r]*$/m;
const FENCES = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm;
function imports(text: string) { const start = text.indexOf(START); const end = text.indexOf(END); return IMPORTS.test((start >= 0 && end > start ? text.slice(0, start) + text.slice(end + END.length) : text).replace(FENCES, '')); }
function applied(text: string, content: string) {
  if (!content.trim()) return !text.includes(START) && !text.includes(END);
  // Git for Windows (core.autocrlf) checks instruction files out with CRLF; that is still the applied block.
  text = text.replace(/\r\n/g, '\n'); content = content.replace(/\r\n/g, '\n');
  const block = `${START}\n## Shared rules for Claude Code and Codex\n\n${content}\n${END}`;
  return text.includes(block) && text.indexOf(START) === text.lastIndexOf(START) && text.indexOf(END) === text.lastIndexOf(END);
}

/** One source of rules; changes replace only the managed block in both engine files. */
export class RulesService {
  private file: string;
  private transientRoots: string[];
  private approvedFile: string;
  /** Device sync's rulesFrom (HubService sets it): it throws when its record cannot be read, which counts as synced. */
  syncedFrom: SyncedFrom = () => null;
  constructor(root: string) { this.file = path.join(root, 'shared-rules.json'); this.approvedFile = path.join(root, APPROVED_FILE); this.transientRoots = [path.join(root, 'coaching'), path.join(root, 'worktrees')]; }
  /**
   * Prepared coaching folders and Trace's own task worktrees are registered but do not count as user projects, and are
   * dropped once deleted: each new worktree registers itself, so they would otherwise fill the registry.
   */
  private transient(directory: string, roots = this.transientKeys()) { return roots.includes(folderKey(path.dirname(directory))); }
  private transientKeys() { return this.transientRoots.map((root) => { try { return folderKey(realDirectory(root)); } catch { return folderKey(root); /* Not created yet. */ } }); }
  private readFile(file: string): FileState {
    let cursor = file;
    for (;;) { try { if (fs.lstatSync(cursor).isSymbolicLink()) throw new HubError('RULES_LINK', 'Shared rules cannot edit paths containing symbolic links.'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent; }
    let text: string | null = null; let mode = 0o600;
    try { const stat = fs.statSync(file); if (!stat.isFile() || stat.size > 1024 * 1024) throw new HubError('RULES_FILE', 'Shared rules require regular instruction files under 1 MiB.'); mode = stat.mode & 0o777; text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { if (e instanceof HubError) throw e; throw new HubError('RULES_FILE', 'Cannot read an instruction file as UTF-8. Existing contents were preserved.'); } }
    return { file, text, fingerprint: hash(text), mode };
  }
  /**
   * Whether Claude Code gets the rules in `directory` without a block in its CLAUDE.md, which would give them twice: its
   * CLAUDE.md imports AGENTS.md (which always holds them, as Codex reads only AGENTS.md), or a CLAUDE.md in a folder above
   * gives them (Claude Code reads every one up the tree; the drive root is left out). `coming`: folders this save gives
   * the rules to.
   */
  private covered(directory: string, claude: string, content: string, coming = new Set<string>()) {
    if (imports(claude)) return true;
    for (let cursor = path.dirname(directory); path.dirname(cursor) !== cursor; cursor = path.dirname(cursor)) if (coming.has(folderKey(cursor)) || this.gives(cursor, content)) return true;
    return false;
  }
  /** The folder's CLAUDE.md gives Claude Code the current rules, in its own block or through AGENTS.md; unreadable: no. */
  private gives(directory: string, content: string) {
    try { const claude = this.readFile(path.join(directory, 'CLAUDE.md')).text; return claude !== null && (applied(claude, content) || (imports(claude) && applied(this.readFile(path.join(directory, 'AGENTS.md')).text ?? '', content))); } catch { return false; }
  }
  /** CLAUDE.md holds the current block, or holds none and Claude Code gets the rules anyway (covered). */
  private claudeHas(directory: string, claude: string, content: string) {
    if (applied(claude, content)) return true; if (!content.trim()) return false;
    return !claude.includes(START) && !claude.includes(END) && this.covered(directory, claude, content);
  }
  private state() {
    const source = this.readFile(this.file);
    try { const state = source.text === null ? { version: 1 as const, content: '', directories: [] } : stateSchema.parse(JSON.parse(source.text)); return { source, state }; }
    catch { throw new HubError('RULES_STATE', 'Saved shared rules could not be read. The existing file was preserved.'); }
  }
  private directory(input: string) {
    if (!path.isAbsolute(input)) throw new HubError('RULES_DIRECTORY', 'Select an absolute project folder.');
    try { const directory = realDirectory(input); if (!fs.statSync(directory).isDirectory()) throw new Error(); return directory; }
    catch { throw new HubError('RULES_DIRECTORY', 'A selected rules project is missing or inaccessible. Remove it from the selection or restore its folder.'); }
  }
  read(directories: string[]): SharedRules {
    const { state } = this.state(); const seen = new Set<string>();
    const targets = [...new Set(directories)].map((input) => {
      try {
      const directory = this.directory(input);
      // Different spellings (symlinks, junctions, raw vs resolved roots) can name one project.
      if (seen.has(directory)) return null; seen.add(directory);
      const claude = this.readFile(path.join(directory, 'CLAUDE.md')); const codex = this.readFile(path.join(directory, 'AGENTS.md'));
      return { directory, claudeHash: claude.fingerprint, codexHash: codex.fingerprint, applied: state.directories.some((item) => folderKey(item) === folderKey(directory)) && this.claudeHas(directory, claude.text ?? '', state.content) && applied(codex.text ?? '', state.content) };
      } catch (e) { return { directory: input, claudeHash: hash(null), codexHash: hash(null), applied: false, error: e instanceof HubError ? e.message : 'Project rules could not be inspected.' }; }
    }).filter((target) => target !== null);
    const pending = this.pending(state.content, state.directories);
    return { content: state.content, revision: revisionOf(state.content), directories: state.directories, targets, ...(pending ? { pending } : {}) };
  }
  verifyLaunch(directory: string) {
    const { state } = this.state();
    if (!state.content.trim()) {
      // No shared rules now, but a project can still carry an old block (for example after rules were cleared on another
      // computer); its removal must be applied first so both engines start from the same instructions.
      for (const name of ['CLAUDE.md', 'AGENTS.md']) {
        let text: string | null = null; try { text = this.readFile(path.join(directory, name)).text; } catch { continue; }
        if (text?.includes(START) || text?.includes(END)) throw new HubError('RULES_NOT_APPLIED', 'Shared rules were cleared, but this project still has the old rules. Apply the change in Shared rules before starting a channel.');
      }
      return;
    }
    const target = this.read([directory]).targets[0];
    if (!target.applied) throw new HubError('RULES_NOT_APPLIED', 'Apply the current Shared rules to this project before starting a channel. Both engines must receive the same saved rules.');
  }
  /**
   * verifyLaunch for a channel's start. With `apply` (Settings → Memory and rules, on unless off), saved rules missing
   * from the folder, or an old block left there after the rules were cleared, are first applied to that folder alone, as
   * Save and apply does (save(): hash checks, backups, atomic replace, the folder registered). Never where Save and apply
   * would refuse (a link in the path, a broken or doubled section, a file it cannot read, a file over 1 MiB, a missing
   * folder, a full registry): the start is then refused as before. Says what it did, or null when no file was written
   * (files that hold the current rules already are never rewritten, only their folder registered).
   * Rules synced from another computer and not yet approved here (adopt, approve) are not applied: the start is refused
   * with RULES_PENDING, which names the computer and the button.
   * All synchronous, so two channels starting in one folder cannot both write: the second finds the rules there.
   */
  launchRules(directory: string, apply: boolean): 'applied' | 'removed' | null {
    try { this.verifyLaunch(directory); return null; }
    catch (refused) {
      if (!apply || !(refused instanceof HubError) || refused.code !== 'RULES_NOT_APPLIED') throw refused;
      const { content, revision, targets: [target], pending } = this.read([directory]);
      // Rules that came from another computer are applied by themselves only once the person approved them here; the
      // older rules are not used instead, since both engines must get the same saved rules (AGENTS.md).
      if (pending) throw new HubError('RULES_PENDING', `${pending.from ? `New shared rules arrived from ${pending.from} and wait` : 'New shared rules are waiting'} for you on this computer. Open Shared rules and choose Use the new rules, then start the channel again.`);
      if (!target || target.error) throw refused;
      // Both files hold the current rules, and only the registry lacks the folder (a new worktree of a project whose
      // files were committed with them): save() registers it without writing either file, and there is nothing to tell.
      const text = (name: string) => this.readFile(path.join(target.directory, name)).text ?? '';
      const current = applied(text('AGENTS.md'), content) && this.claudeHas(target.directory, text('CLAUDE.md'), content);
      try { this.save(content, revision, [{ directory: target.directory, claudeHash: target.claudeHash, codexHash: target.codexHash }]); }
      catch (error) {
        // A save whose undo failed is told as it is; otherwise the start is refused as before, unless the rules are there
        // now (another Trace process applied them in between, which save's hash checks refused to overwrite).
        if (error instanceof HubError && error.code === 'RULES_RESTORE') throw error;
        try { this.verifyLaunch(directory); return null; } catch { throw refused; }
      }
      this.verifyLaunch(directory);
      return current ? null : content.trim() ? 'applied' : 'removed';
    }
  }
  /**
   * `approve`: the person saved on the Shared rules page, which also approves rules synced from another computer. Every
   * other save (a channel's start, a new worktree, a coaching folder) leaves them waiting.
   */
  save(content: string, revision: string, targets: RulesTargetReference[], approve = false): SharedRules {
    const { source, state } = this.state(); if (revisionOf(state.content) !== revision) throw new HubError('RULES_CHANGED', 'Shared rules changed since you opened the editor. Reload before saving.');
    // Validate even when saving a draft without selected projects.
    replaceRules('', content);
    const selected = targets.map((target) => ({ ...target, directory: this.directory(target.directory) }));
    if (new Set(selected.map((t) => t.directory)).size !== selected.length) throw new HubError('RULES_DIRECTORY', 'Select each project once.');
    // `after` null: the file is deleted (it held only the rules, which were removed).
    const writes: { before: FileState; after: string | null }[] = [];
    const coming = new Set(content.trim() ? selected.map((t) => folderKey(t.directory)) : []);
    for (const target of selected) for (const [name, expected] of [['CLAUDE.md', target.claudeHash], ['AGENTS.md', target.codexHash]]) {
      const before = this.readFile(path.join(target.directory, name)); if (before.fingerprint !== expected) throw new HubError('RULES_CHANGED', 'Project instructions changed since inspection. Reload to preserve those changes. Your unsaved rules remain in the editor.');
      // A CLAUDE.md whose folder gets the rules for Claude Code another way (covered) is given no block, so they come once.
      // One Git tracks keeps the block it has, brought up to date: the project's other copies may lack that other way, and
      // taking it out would change, or delete, a file of the repository.
      const covered = name === 'CLAUDE.md' && !!content.trim() && this.covered(target.directory, before.text ?? '', content, coming) && !(before.text?.includes(START) && gitTracks(before.file));
      const result = replaceRules(before.text ?? '', covered ? '' : content); if (Buffer.byteLength(result) > 1024 * 1024) throw new HubError('RULES_FILE', 'Applying rules would exceed the 1 MiB instruction-file limit.');
      const after = before.text !== null && before.text.includes(START) && !result.trim() ? null : result;
      // A file that holds the current block already (applied() reads CRLF and LF alike) is left as it is: a worktree's
      // checkout (core.autocrlf) would otherwise show a change of line endings only. The folder is still registered below.
      // Only Save and apply on the Shared rules page (approve) takes a covered CLAUDE.md's block out, its doubled rules.
      if (before.text !== after && !(before.text === null && after === '') && !(before.text !== null && applied(before.text, content) && !(covered && approve))) writes.push({ before, after });
    }
    // Drop deleted prepared coaching folders and worktrees so they cannot fill the registry. Never prune user projects:
    // a network share or removable drive can be briefly unreachable. A project saved again replaces its older spelling.
    const chosen = new Map(selected.map((t) => [folderKey(t.directory), t.directory])); const roots = this.transientKeys();
    const directories = [...new Set([...state.directories.map((directory) => chosen.get(folderKey(directory)) ?? directory).filter((directory) => !this.transient(directory, roots) || fs.existsSync(directory)), ...selected.map((t) => t.directory)])];
    if (directories.filter((directory) => !this.transient(directory, roots)).length > 100 || directories.length > 200) throw new HubError('RULES_LIMIT', 'At most 100 projects can be registered for shared rules.');
    const afterState = JSON.stringify({ version: 1, content, directories }, null, 2) + '\n';
    writes.push({ before: source, after: afterState });
    const completed: typeof writes = [];
    try {
      for (const write of writes) {
        if (this.readFile(write.before.file).fingerprint !== write.before.fingerprint) throw new HubError('RULES_CHANGED', 'A file changed during save. Reload and retry.');
        if (write.before.text !== null) keepBackup(write.before.file, write.before.text);
        if (write.after === null) fs.unlinkSync(write.before.file); else this.replace(write.before.file, write.after, write.before.mode);
        completed.push(write);
      }
    } catch (error) {
      let incomplete = false;
      for (const write of [...completed].reverse()) try { if (this.readFile(write.before.file).fingerprint !== hash(write.after)) { incomplete = true; continue; } if (write.before.text === null) fs.unlinkSync(write.before.file); else this.replace(write.before.file, write.before.text, write.before.mode); } catch { incomplete = true; }
      if (incomplete) throw new HubError('RULES_RESTORE', 'Save failed; another change or file lock prevented full restoration. Review the instruction files; earlier versions are kept under config-backups in the Trace data folder.');
      if (error instanceof HubError) throw error;
      throw new HubError('RULES_SAVE', 'Rules could not be saved. Changes from this save were restored. Check file permissions and retry.');
    }
    // Text written here (a change of the rules on this computer), or saved by the person on the Shared rules page, is
    // approved. Recorded once the files are written: a save that fails leaves the approval as it was.
    if (approve || content !== state.content) this.recordApproved(content, 'Your rules were saved, but Trace could not record them as approved on this computer, so channels do not apply them by themselves yet. Check that Trace’s data folder can be written, then choose Use the new rules on the Shared rules page.');
    return this.read(selected.map((t) => t.directory));
  }
  /**
   * Takes a project whose folder was deleted out of the registry, at the person's request (save() never prunes user
   * projects, since a share or drive can be briefly unreachable). Only the registry changes: no project file is touched.
   */
  forget(input: string) {
    if (!path.isAbsolute(input)) throw new HubError('RULES_DIRECTORY', 'Select an absolute project folder.');
    const { source, state } = this.state(); const key = folderKey(input); const matches = state.directories.filter((directory) => folderKey(directory) === key);
    if (!matches.length) throw new HubError('RULES_UNKNOWN', 'That project is not registered for shared rules. Reload Shared rules to see the current list.');
    if ([input, ...matches].some((directory) => present(directory))) throw new HubError('RULES_PRESENT', 'That project folder still exists, so Trace keeps it. Only a project whose folder was deleted can be removed here.');
    // An unplugged USB or mapped drive, or an unmounted disk, hides a folder that still exists: keep the project.
    const offline = [input, ...matches].map(volume).find((root) => root !== null && !fs.existsSync(root));
    if (offline) throw new HubError('RULES_OFFLINE', `The drive ${offline} is not connected, so Trace cannot tell whether the project folder was deleted. Connect the drive and check again, or leave the project registered.`);
    if (this.readFile(this.file).fingerprint !== source.fingerprint) throw new HubError('RULES_CHANGED', 'Shared rules changed while removing the project. Reload and retry.');
    if (source.text !== null) keepBackup(this.file, source.text);
    this.replace(this.file, JSON.stringify({ version: 1, content: state.content, directories: state.directories.filter((directory) => folderKey(directory) !== key) }, null, 2) + '\n', source.mode);
  }
  /** The saved rules text, without project targets (device sync compares and carries only this). */
  content() { return this.state().state.content; }
  /**
   * Replaces the saved rules text with a version from another computer. Project files are not touched, and the new rules
   * wait for the person (pending: their text is not the approved one): until they choose Use the new rules (approve) or
   * Save and apply on the Shared rules page, channels in a project without them do not start, and none applies them by
   * itself. The older rules are not used meanwhile, since both engines must get the same saved rules.
   */
  adopt(content: string) {
    replaceRules('', content);
    const { source, state } = this.state(); if (state.content === content) return;
    if (this.readFile(this.file).fingerprint !== source.fingerprint) throw new HubError('RULES_CHANGED', 'Shared rules changed during sync. It will retry.');
    // An install from before the approval record treats its text as approved (made here, pending): it is recorded now,
    // before the text changes, so the new text cannot pass for it.
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    if (this.approval() === 'missing' && !this.pending(state.content, state.directories)) this.writeApproved(state.content);
    if (source.text !== null) keepBackup(this.file, source.text);
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    this.replace(this.file, JSON.stringify({ version: 1, content, directories: state.directories }, null, 2) + '\n', source.mode);
  }
  /** Use the new rules: the person approves rules synced from another computer, which channels' starts then apply. */
  approve(revision: string): SharedRules {
    if (revisionOf(this.state().state.content) !== revision) throw new HubError('RULES_CHANGED', 'Shared rules changed since you opened them. Reload and review them again.');
    this.recordApproved(this.state().state.content, 'Trace could not record your approval: its data folder could not be written. Check its permissions and free space, then choose Use the new rules again.');
    return this.read([]);
  }
  /**
   * Whether the saved text waits for approval, and where it came from: any text whose revision is not the approved one
   * (an approval record that cannot be read counts as none, so it fails closed). Without a record at all (an install from
   * before it), the text is pending only if device sync says it came from another computer, or cannot say, and no
   * registered project holds it already (applied by hand on that older version: approved, and recorded so).
   * `from` names where the text came from only when that is known: device sync's computer, or a restored backup; not
   * for this computer's own save whose approval could not be recorded (`unrecorded`), nor when nothing can say.
   */
  private pending(content: string, directories: string[]): { from?: string; at: string } | null {
    const approved = this.approval(); if (typeof approved === 'string' ? false : approved.revision === revisionOf(content)) return null;
    let from: { name: string; at: string } | null; let known = true; try { from = this.syncedFrom(); } catch { from = null; known = false; }
    if (approved === 'missing' && known && !from) return null;
    if (approved === 'missing' && from && directories.some((directory) => this.holds(directory, content))) { try { this.writeApproved(content); } catch { /* Written at the next look. */ } return null; }
    const source = this.unrecorded === revisionOf(content) ? undefined : from?.name || (typeof approved === 'string' ? undefined : approved.from);
    return { ...(source ? { from: source } : {}), at: source && from ? from.at : '' };
  }
  /**
   * AGENTS.md holds exactly `content`'s block and CLAUDE.md gives it to Claude Code (claudeHas); a folder that cannot be
   * read does not. A missing CLAUDE.md counts as empty (a covered folder needs none).
   */
  private holds(directory: string, content: string) {
    try { const [claude, codex] = ['CLAUDE.md', 'AGENTS.md'].map((name) => this.readFile(path.join(directory, name)).text); return codex !== null && applied(codex, content) && this.claudeHas(directory, claude ?? '', content); } catch { return false; }
  }
  /** This computer's saved text whose approval could not be recorded (save): told without naming another computer. */
  private unrecorded: string | null = null;
  private approval(): { revision: string | null; from?: string } | 'missing' | 'bad' {
    let text: string | null; try { text = this.readFile(this.approvedFile).text; } catch { return 'bad'; }
    if (text === null) return 'missing';
    try { return approvedSchema.parse(JSON.parse(text)); } catch { return 'bad'; }
  }
  private writeApproved(content: string) { this.replace(this.approvedFile, JSON.stringify({ version: 1, revision: revisionOf(content) }) + '\n', 0o600); }
  /** Records `content` as approved; a failure is told in `message`'s words, and another try writes it afresh. */
  private recordApproved(content: string, message: string) { try { this.writeApproved(content); this.unrecorded = null; } catch { this.unrecorded = revisionOf(content); throw new HubError('RULES_APPROVE', message); } }
  private replace(file: string, text: string, mode: number) {
    const temporary = file + '.coding-hub-' + randomUUID();
    try { fs.writeFileSync(temporary, text, { mode, flag: 'wx' }); fs.renameSync(temporary, file); }
    finally { try { fs.unlinkSync(temporary); } catch { /* Renamed or absent. */ } }
  }
}
