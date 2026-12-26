import { useShallow } from 'zustand/react/shallow';
import { HelpTip } from './HelpTip';
import { ConfirmStep } from './ConfirmStep';
import { SwitchField } from './Switch';
import { allCommitRefs, describeCommits, MAX_REFS, type CommitStatus } from '../../shared/commit-refs';
import { decisions, decisionTitle, itemTitle, MAX_DECISION_TEXT, MAX_ITEM_TEXT, OPEN_PREFIX, openItems, resolvedTitle, retiredTitle } from '../../shared/memory-items';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Cable, RefreshCw, Plus, Trash2, BookOpen, Cloud, ArrowUpRight, Check, FolderSync, FileText, TriangleAlert, Pin, ListTodo, PenLine, Coins, Database, CircleAlert } from 'lucide-react';
import type { DriveStatus, MemoryConflict, MemoryEntry, MemoryLock, MemoryNote, MemoryPlace, PriceRate } from '../../shared/hub';
import { useWorkspaceStore } from '../state/workspace-store';
import { hubCall, useHubStore } from '../state/hub-store';
import { memoryKeySchema } from '../../shared/schemas';
import { useDraft } from '../state/drafts';
import { channelDirectory } from '../state/channel-names';
import { useAdvanced } from '../state/simple-mode';
import { decideSync, useSyncAsk } from '../state/sync-ask';
import { MemoryLockSetting, Strangers } from './MemoryLock';


export function useOperation() {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  async function run(action: () => Promise<void>) { if (busy) return; setBusy(true); setError(''); setNotice(''); try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Operation failed.'); } finally { setBusy(false); } }
  return { busy, error, notice, setError, setNotice, run };
}
export function Feedback({ error, notice }: { error: string; notice: string }) { return <>{error && <div className="hub-feedback error-message" role="alert">{error}</div>}{notice && <div className="hub-feedback success" role="status"><Check size={15} />{notice}</div>}</>; }
function ProjectSelect({ directory, onChange }: { directory: string | null; onChange: (directory: string | null) => void }) {
  const { rootDirectory, sessions } = useWorkspaceStore(useShallow((s) => ({ rootDirectory: s.rootDirectory, sessions: s.sessions }))); const directories = [...new Set([rootDirectory, ...sessions.map((s) => channelDirectory(s, rootDirectory))].filter((d): d is string => !!d))];
  return <label className="ui-field hub-project">Project context<select value={directory ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">User configuration only</option>{directories.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>;
}
/** The page heading (ui-page-head): an icon, the title, one line, actions; inside Settings the title names the page within its section. */
function Heading({ title, description, icon: Icon, actions }: { title: string; description: string; icon: typeof Cable; actions?: ReactNode }) { return <header className="ui-page-head"><span className="ui-page-icon"><Icon aria-hidden="true" /></span><div><h2>{title}</h2><p>{description}</p></div>{actions && <div className="ui-page-actions">{actions}</div>}</header>; }
/** Explanation that would otherwise be a paragraph in a card: closed until asked for (docs/design/midnight, section 7). */

/** For a note naming commits: whether each is in this folder's clone and pushed, as Git knows since the last fetch. */
function NoteCommits({ directory, content }: { directory: string | null; content: string }) {
  // At most MAX_REFS are checked; the line says how many more the note names, as read_memory does.
  const all = allCommitRefs(content); const refs = all.slice(0, MAX_REFS); const key = refs.join(','); const [status, setStatus] = useState<CommitStatus | null>(null);
  // An answer for a note or folder no longer shown is dropped (a slower earlier check would otherwise land under this note).
  useEffect(() => { let active = true; setStatus(null); if (directory && refs.length) void hubCall<CommitStatus>({ action: 'memory-commits', directory, shas: refs }).then((value) => { if (active) setStatus(value); }).catch(() => { if (active) setStatus(null); }); return () => { active = false; }; }, [directory, key]);
  if (!refs.length) return null;
  return <p className="muted" role="status">{status ? describeCommits(status, all.length - refs.length) : directory ? 'Checking its commits…' : 'Choose the project folder to check its commits.'}</p>;
}

/** While the notes under the key in use are read: decisions, open items and handoffs all come from them. */
function NotesLoading({ what = 'notes' }: { what?: string }) { return <div className="ui-empty" role="status"><RefreshCw className="spin" aria-hidden="true" /><h4>Loading {what}…</h4><p>Reading the notes saved under this project key.</p></div>; }
/** Pinned decisions: shown to every channel at launch until retired; each with Retire, and a field to pin one. */
function Decisions({ project, notes, loading, refresh }: { project: string; notes: MemoryNote[]; loading: boolean; refresh: () => Promise<void> }) {
  const op = useOperation(); const [text, setText] = useState(''); const items = decisions(notes);
  return <article className="ui-card memory-items"><div className="ui-card-head"><Pin aria-hidden="true" /><h3>Pinned decisions</h3><span className="ui-count neutral">{items.length}</span><HelpTip label="Help: pinned decisions" text="Decisions every channel sees first, whatever their age, until retired. Agents pin them with write_handoff and retire them with retire_decision." /></div>
    {items.length > 0 ? <ul className="ui-list">{items.map((item) => <li className="ui-row" key={item.id}><span className="ui-row-main"><strong title={item.text}>{item.text}</strong><small>{item.author} · {new Date(item.createdAt).toLocaleString()}</small></span><button className="quiet-button" disabled={op.busy} onClick={() => void op.run(async () => { await hubCall<MemoryNote>({ action: 'memory-write', project, title: retiredTitle(item), content: 'Retired by hand in Trace.', author: 'human', supersedes: item.id }); await refresh(); op.setNotice('Retired.'); })}>Retire</button></li>)}</ul>
      : loading ? <NotesLoading /> : <div className="ui-empty"><Pin aria-hidden="true" /><h4>No pinned decisions</h4><p>Pin one here, or an agent pins one in its handoff.</p></div>}
    <form className="hub-toolbar" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; void op.run(async () => { await hubCall<MemoryNote>({ action: 'memory-write', project, title: decisionTitle(text), content: text.trim(), author: 'human' }); setText(''); await refresh(); op.setNotice('Pinned.'); }); }}><label className="ui-field">New decision<input aria-label="New pinned decision" maxLength={MAX_DECISION_TEXT} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: predictions from Barrett only" /></label><button className="button secondary" disabled={op.busy || !text.trim()}>Pin</button></form>
    <Feedback error={op.error} notice={op.notice} />
  </article>;
}

/** Open items left in the project's notes: each with Resolve, and a field to add one by hand. */
function OpenItems({ project, notes, loading, refresh }: { project: string; notes: MemoryNote[]; loading: boolean; refresh: () => Promise<void> }) {
  const op = useOperation(); const [text, setText] = useState(''); const items = openItems(notes);
  return <article className="ui-card memory-items"><div className="ui-card-head"><ListTodo aria-hidden="true" /><h3>Open items</h3><span className="ui-count neutral">{items.length}</span><HelpTip label="Help: open items" text="What channels left to do or decide. Agents see them first at launch and resolve them with resolve_open_item; resolved items stay in the notes." /></div>
    {items.length > 0 ? <ul className="ui-list">{items.map((item) => <li className="ui-row" key={item.id}><span className="ui-row-main"><strong title={item.text}>{item.text}</strong><small>{item.author} · {new Date(item.createdAt).toLocaleString()}</small></span><button className="quiet-button" disabled={op.busy} onClick={() => void op.run(async () => { await hubCall<MemoryNote>({ action: 'memory-write', project, title: resolvedTitle({ title: OPEN_PREFIX + item.text }), content: 'Resolved by hand in Trace.', author: 'human', supersedes: item.id }); await refresh(); op.setNotice('Resolved.'); })}>Resolve</button></li>)}</ul>
      : loading ? <NotesLoading /> : <div className="ui-empty"><ListTodo aria-hidden="true" /><h4>No open items</h4><p>Add one here, or an agent leaves one in its handoff.</p></div>}
    <form className="hub-toolbar" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; void op.run(async () => { await hubCall<MemoryNote>({ action: 'memory-write', project, title: itemTitle(text), content: text.trim(), author: 'human' }); setText(''); await refresh(); op.setNotice('Added.'); }); }}><label className="ui-field">New open item<input aria-label="New open item" maxLength={MAX_ITEM_TEXT} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: delete the exported CSV" /></label><button className="button secondary" disabled={op.busy || !text.trim()}>Add</button></form>
    <Feedback error={op.error} notice={op.notice} />
  </article>;
}

/** How long typing in the project key field pauses before the key is used. */
const KEY_PAUSE_MS = 800;
/** The key a project key field settles on when the person presses Enter or leaves it: what they typed when it is a valid key, otherwise the key in use, so the field never shows a key the buttons do not act on. */
export function committedKey(typed: string, current: string): string { return memoryKeySchema.safeParse(typed).success ? typed : current; }
/** A handoff not saved yet; `project`: the key of the note a revision replaces. */
type HandoffDraft = { title: string; content: string; supersedes?: string; project?: string };
const NO_HANDOFF: HandoffDraft = { title: '', content: '' };
/** The key the page opens on: a revision's own (the key it was chosen under), so coming back keeps it; else none yet (the folder's automatic key follows). */
export function openingKey(draft: HandoffDraft): string | null { return draft.supersedes && draft.project ? draft.project : null; }
/** A revision belongs to its note's key: it is dropped once notes under another key are shown, and kept under its own. */
export function keptHandoff(draft: HandoffDraft, project: string): HandoffDraft { return draft.supersedes && draft.project !== project ? NO_HANDOFF : draft; }
/** The key no folder has given yet: the page opens on it until the folder's automatic key answers. */
const NO_KEY = 'coding-hub';
/**
 * The key in use once a folder's automatic key answers: the new key while the one in use was automatic (none yet, or the
 * folder before's), so choosing another project shows and writes that project's notes. A key typed by hand, a picked
 * note's, or a revision's (`kept`) stays.
 */
export function followedKey(current: string, key: string, previousAuto: string | null, kept: string | null): string { return (current === NO_KEY || current === previousAuto) && !kept ? key : current; }
/** The folder's key a revision being written holds back (it would be dropped under another key): followed once the revision is saved or cancelled. Null when the key would not have moved. */
export function heldKey(current: string, key: string, previousAuto: string | null, kept: string | null): string | null { return kept && followedKey(current, key, previousAuto, null) !== current ? key : null; }
/** What the Memory page says of where a project's notes go. */
export function placeWords({ here, by }: MemoryPlace): string {
  if (here) return 'These notes stay on this computer. Nothing of this project goes to Google Drive or comes from it.';
  if (by) return `Turned on at ${by}, so this computer doesn’t sync this project either. If you turn it off here, ${by} turns it on again while it is still on there.`;
  return 'For work with patients, clients or anything else that should not be in Google Drive.';
}
/** Where a project's notes go: nobody has said yet, kept out of Drive, or synced. `null`: not known. */
export type NotesPlace = 'undecided' | 'kept' | 'synced' | null;
export const notesPlace = (place: MemoryPlace | null): NotesPlace => !place ? null : place.here || place.by !== null ? 'kept' : place.chosen === false ? 'undecided' : 'synced';
/** The choice a project gets before its notes first go to Drive, as the notice asks it (Toasts.tsx SyncAsk). */
export function FirstSync({ busy, onSync, onKeep }: { busy: boolean; onSync: () => void; onKeep: () => void }) {
  return <div className="memory-keep memory-first"><strong>Sync this project’s memory with Google Drive?</strong><p className="ui-hint">Its notes are only on this computer until you choose. Sync it puts them in your Google Drive folder for your other computers. Keep it here suits work with patients, clients or anything else that should not be in Google Drive.</p><div><button type="button" className="button primary small" disabled={busy} onClick={onSync}>Sync it</button><button type="button" className="button secondary small" disabled={busy} onClick={onKeep}>Keep it here</button></div></div>;
}
/** One project's notes kept out of Drive. Turning it on takes the copies off Drive, so it is asked first; a project not on Drive yet gets the choice instead. */
function KeepHere({ project, busy, onPlace, act }: { project: string; busy: boolean; /** Where the project's notes go, once known. */ onPlace: (place: NotesPlace) => void; act: (work: () => Promise<void>, notice: () => string) => void }) {
  const [place, setPlace] = useState<MemoryPlace | null>(null); const [asking, setAsking] = useState(false); const answered = useSyncAsk((state) => state.answered);
  useEffect(() => { let active = true; setPlace(null); setAsking(false); hubCall<MemoryPlace>({ action: 'memory-place', project }).then((value) => { if (active) setPlace(value); }).catch(() => { /* The switch is left out. */ }); return () => { active = false; }; }, [project, answered]);
  useEffect(() => { onPlace(notesPlace(place)); }, [place, onPlace]);
  if (!place) return null; const on = place.here || place.by !== null;
  const first = (sync: boolean) => act(() => decideSync(project, sync), () => sync ? 'This project’s notes sync with Google Drive from now on.' : 'This project’s notes stay on this computer.');
  if (notesPlace(place) === 'undecided') return <FirstSync busy={busy} onSync={() => first(true)} onKeep={() => first(false)} />;
  const keep = (next: boolean) => { setAsking(false); let left: number | null = 0; act(async () => { left = (await hubCall<{ left: number | null }>({ action: 'memory-keep', project, on: next })).left; setPlace(await hubCall<MemoryPlace>({ action: 'memory-place', project })); }, () => !next ? 'This project’s notes sync with Google Drive again.' : left === null ? 'Notes stay on this computer from now on. Google Drive could not be reached, so the copies there are taken off when it can.' : left ? `Notes stay on this computer from now on. ${left} on Drive differ from the ones here or could not be checked, so Trace left them there: check them in Google Drive.` : 'Notes stay on this computer, and their copies are off Google Drive.'); };
  return <div className="memory-keep"><SwitchField checked={on} disabled={busy} onChange={(next) => { if (next) setAsking(true); else keep(false); }}>Keep this project’s memory on this computer</SwitchField><p className="ui-hint">{placeWords(place)}</p>
    {asking && !on && <ConfirmStep question="Keep this project’s notes out of Google Drive? Trace takes the copies off Drive once this computer has them; Google keeps deleted files in its Trash for up to 30 days. Your other computers keep the notes they have and stop syncing this project. Update Trace on them first, as an older version puts its notes back." action="Keep them here" keep="Go on syncing" busy={busy} actionClassName="button small primary" onConfirm={() => keep(true)} onCancel={() => setAsking(false)} />}
  </div>;
}
export function MemoryPanel() {
  const root = useWorkspaceStore((s) => s.rootDirectory); const [directory, setDirectory] = useState(root); const [notes, setNotes] = useState<MemoryNote[]>([]); const [selected, setSelected] = useState<string | null>(null); const [installing, setInstalling] = useState(false);
  const [query, setQuery] = useState(''); const [conflicts, setConflicts] = useState<MemoryConflict[]>([]);
  /** The handoff being written outlives the page and a change of key (useDraft); a revision belongs to its note's key. */
  const [handoff, setHandoff] = useDraft('memory:handoff', NO_HANDOFF); const { title, content, supersedes } = handoff;
  // A revision under a key chosen by hand opens on that key again: the folder's automatic key would drop it (keptHandoff).
  const restored = useRef(openingKey(handoff)); const [project, setProject] = useState(restored.current ?? NO_KEY);
  /** The draft and key as they are when a folder's key answers, and the folder's key a revision held back (`from`: the key it stayed on). */
  const draft = useRef(handoff); draft.current = handoff; const shown = useRef(project); shown.current = project; const held = useRef<{ from: string; to: string } | null>(null);
  // The revision is saved or cancelled: the folder chosen meanwhile is followed, unless another key was chosen since.
  useEffect(() => { const wait = held.current; if (supersedes || !wait) return; held.current = null; setProject((current) => current === wait.from ? wait.to : current); }, [supersedes]);
  const setTitle = (value: string) => setHandoff((current) => ({ ...current, title: value })); const setContent = (value: string) => setHandoff((current) => ({ ...current, content: value }));
  // Filtered again only when the notes or the search change, not on each key typed in the title or notes fields.
  const visibleNotes = useMemo(() => { const wanted = query.toLowerCase().trim(); return wanted ? notes.filter((note) => `${note.title} ${note.content} ${note.author}`.toLowerCase().includes(wanted)) : notes; }, [notes, query]);
  const prefs = useHubStore((s) => s.preferences); const op = useOperation(); const note = notes.find((n) => n.id === selected);
  /** The project key, the folder's automatic key and memory for CLIs run outside Trace are the technical layer: with advanced tools. */
  const advanced = useAdvanced();
  /** The notes' load for the key in use: the list waits for it, and a failure reads as one, not as "No handoffs yet". */
  const [notesLoad, setNotesLoad] = useState<{ state: 'loading' | 'ready' | 'failed'; error?: string }>({ state: 'loading' });
  /** The notes failed to read: the open items and decisions alone, which a project too full to list still gives, so they can be resolved. */
  const itemsOnly = () => hubCall<MemoryNote[]>({ action: 'memory-items', project }).catch((): MemoryNote[] => []);
  async function refresh() { try { setNotes(await hubCall<MemoryNote[]>({ action: 'memory-list', project })); setNotesLoad({ state: 'ready' }); } catch (e) { setNotes(await itemsOnly()); setNotesLoad({ state: 'failed', error: (e as Error).message }); } }
  /**
   * The key as typed. It is used once it is a valid key and typing pauses (or on Enter, or leaving the field): each key
   * used is listed and kept in Drive sync until Trace restarts, so partial keys are not.
   */
  const [keyText, setKeyText] = useState(project);
  useEffect(() => { setKeyText(project); }, [project]);
  const applyKey = (value: string) => { if (value !== project && memoryKeySchema.safeParse(value).success) setProject(value); };
  const commitKey = () => { const key = committedKey(keyText, project); setKeyText(key); applyKey(key); };
  useEffect(() => { const timer = setTimeout(() => applyKey(keyText), KEY_PAUSE_MS); return () => clearTimeout(timer); }, [keyText]); // eslint-disable-line react-hooks/exhaustive-deps
  // Automatic memory files notes under a key derived from the repository, so show it for the selected project.
  const [autoKey, setAutoKey] = useState<string | null>(null);
  /** The last folder's automatic key that answered: a folder whose key cannot be read, or no folder, leaves it, so the next one still follows. */
  const previousAuto = useRef<string | null>(null);
  /** Why the Drive folder cannot be used (a Windows path on a Mac, a folder that is gone), so sync never fails unseen. */
  const [driveProblem, setDriveProblem] = useState<string | null>(null); const [place, setPlace] = useState<NotesPlace>(null);
  /** What encryption on Drive comes to here, and the plain notes there that it leaves alone until the person says so. */
  const [lockState, setLockState] = useState<MemoryLock['state'] | null>(null); const [strangers, setStrangers] = useState<MemoryNote[]>([]); const [strangersLoad, setStrangersLoad] = useState(0);
  useEffect(() => { let active = true; setStrangers([]); if (lockState === 'on' && project !== NO_KEY) hubCall<MemoryNote[]>({ action: 'memory-strangers', project }).then((value) => { if (active) setStrangers(value); }).catch(() => { /* Asked again as the page opens. */ }); return () => { active = false; }; }, [project, lockState, strangersLoad]);
  /** The project's own coding-hub-memory entries: one with another key or notes folder splits the notes in two. */
  const [entries, setEntries] = useState<MemoryEntry[]>([]); const [entriesLoad, setEntriesLoad] = useState(0);
  useEffect(() => { let active = true; setEntries([]); if (directory) hubCall<MemoryEntry[]>({ action: 'memory-entries', directory }).then((value) => { if (active) setEntries(value); }).catch(() => { /* Shown as no entries. */ }); return () => { active = false; }; }, [directory, entriesLoad]);
  const splitEntries = entries.filter((entry) => entry.key !== null && !entry.current); const foreignEntries = entries.filter((entry) => entry.key === null);
  useEffect(() => { let active = true; hubCall<DriveStatus>({ action: 'drive-status' }).then((status) => { if (active) setDriveProblem(status.problem ?? null); }).catch(() => { /* The Sync now button reports it. */ }); return () => { active = false; }; }, [prefs.driveDirectory]);
  useEffect(() => { let active = true; setAutoKey(null); if (directory) hubCall<string>({ action: 'memory-key', directory }).then((key) => { if (!active) return; setAutoKey(key); /* Open on the notes channels in this folder actually use, and follow the folder when it changes, unless another key was chosen or a revision is being written (it would be dropped under the new key: held until it is saved or cancelled). */ const kept = restored.current ?? openingKey(draft.current); restored.current = null; const before = previousAuto.current; previousAuto.current = key; const later = heldKey(shown.current, key, before, kept); held.current = later ? { from: shown.current, to: later } : null; setProject((current) => followedKey(current, key, before, kept)); }).catch(() => {}); return () => { active = false; }; }, [directory]);
  // A note picked in the command menu switches to its project key and reloads it. The pick belongs to that one load: an
  // earlier load (one that answered before React discarded it, as on a slow computer) neither takes it nor clears it.
  const requested = useWorkspaceStore((s) => s.openMemoryNote); const pendingNote = useRef<{ id: string; load: number } | null>(null); const loads = useRef(0); const [load, setLoad] = useState(0);
  useEffect(() => { if (!requested) return; const next = ++loads.current; pendingNote.current = { id: requested.id, load: next }; setQuery(''); setProject(requested.project); setLoad(next); useWorkspaceStore.setState({ openMemoryNote: null }); }, [requested]);
  useEffect(() => { let active = true; setNotesLoad({ state: 'loading' }); hubCall<MemoryNote[]>({ action: 'memory-list', project }).then((value) => { if (!active) return; const pick = pendingNote.current?.load === load ? pendingNote.current.id : null; if (pick) pendingNote.current = null; setNotes(value); setNotesLoad({ state: 'ready' }); setSelected(pick); setHandoff((current) => keptHandoff(current, project)); setConflicts([]); }).catch((e) => { if (!active) return; setNotesLoad({ state: 'failed', error: e.message }); void itemsOnly().then((value) => { if (active) setNotes(value); }); }); return () => { active = false; }; }, [project, load]);
  const inspectConflicts = () => void op.run(async () => { const found = await hubCall<MemoryConflict[]>({ action: 'drive-conflicts', project }); setConflicts(found); if (!found.length) op.setNotice('No Drive conflicts for this project key.'); });
  return <section className="feature-panel hub-panel memory-panel"><Heading title="Shared memory notes" description="Decisions, checks and remaining work, carried between Claude Code and Codex channels." icon={BookOpen} actions={<button className="button secondary" disabled={op.busy} onClick={() => void op.run(refresh)}><RefreshCw size={15} />Refresh</button>} /><Feedback error={op.error} notice={op.notice} />
    <article className="ui-card memory-project"><div className="ui-card-head"><FolderSync aria-hidden="true" /><h3>Project and sync</h3></div>
      <div className="hub-toolbar memory-fields"><ProjectSelect directory={directory} onChange={setDirectory} />{advanced && <label className="ui-field project-key">Shared project key<input value={keyText} onChange={(e) => setKeyText(e.target.value)} onBlur={commitKey} onKeyDown={(e) => { if (e.key === 'Enter') commitKey(); }} pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,79}" maxLength={80} aria-invalid={keyText !== '' && !memoryKeySchema.safeParse(keyText).success} /></label>}</div>
      {advanced && <div className="memory-key-notes">{autoKey ? <p className="ui-hint ui-help-line">Automatic memory key for this project: <code>{autoKey}</code><HelpTip label="Help: project keys" text="Clones with the same Git remote share this key on every computer. Use the same project key on each computer to share its handoffs." /></p> : <p className="ui-hint">Use the same project key on each computer to share its handoffs.</p>}{autoKey && autoKey !== project && <button className="button secondary small" onClick={() => setProject(autoKey)}>Show automatic notes</button>}</div>}
      {splitEntries.length > 0 && directory && <div className="ui-banner danger memory-entry-banner" role="alert"><CircleAlert aria-hidden="true" /><span>{splitEntries.map((entry) => <code key={entry.file}>{entry.file}</code>)} {splitEntries.length === 1 ? 'starts' : 'start'} coding-hub-memory with {splitEntries.some((entry) => entry.key !== autoKey) ? <>the key <code>{splitEntries.find((entry) => entry.key !== autoKey)?.key}</code></> : 'another notes folder'}, so channels there use different notes from Trace’s automatic memory{autoKey ? <> (<code>{autoKey}</code>)</> : null}. If the file is committed, the change shows up for everyone who uses it.</span><button className="button secondary small" disabled={op.busy} onClick={() => void op.run(async () => { const changed = await hubCall<string[]>({ action: 'memory-use-auto-key', directory }); setEntriesLoad((value) => value + 1); op.setNotice(changed.length ? `Updated ${changed.join(' and ')}. Restart CLIs started outside Trace to use it.` : 'Already using the automatic key.'); })}>Use automatic key</button></div>}
      {foreignEntries.length > 0 && <div className="ui-banner warning memory-entry-banner"><TriangleAlert aria-hidden="true" /><span>{foreignEntries.map((entry) => <code key={entry.file}>{entry.file}</code>)} {foreignEntries.length === 1 ? 'has' : 'have'} a coding-hub-memory entry Trace did not install, so automatic memory tools are off for channels in this folder. Remove it on the MCP servers page to turn them back on.</span></div>}
      <div className="memory-connection"><span className="ui-avatar accent" aria-hidden="true"><Cloud /></span><div><strong>Google Drive for desktop</strong><code>{prefs.driveDirectory || 'No sync folder selected'}</code>{driveProblem ? <small role="alert" className="error-message">{driveProblem} Change it in Settings.</small> : place === 'kept' ? <small>This project’s notes are kept out of it.</small> : place === 'undecided' ? <small>Nothing of this project goes there until you choose below.</small> : lockState === 'needs-key' || lockState === 'elsewhere' ? <small>Nothing syncs from this computer now: see Encryption below.</small> : <small>Local copies stay available offline. Sync retries every 30 seconds while this project is open.</small>}</div><button className="button secondary" disabled={op.busy || place === 'kept' || place === 'undecided'} onClick={() => void op.run(async () => { const result = await hubCall<{ uploaded: number; downloaded: number }>({ action: 'drive-sync', project }); await refresh(); op.setNotice(`Folder sync complete: ${result.uploaded} added to Drive, ${result.downloaded} imported. Google Drive handles cloud upload.`); })}><RefreshCw size={14} />Sync now</button></div>
      {project !== NO_KEY && <KeepHere key={project} project={project} busy={op.busy} onPlace={setPlace} act={(work, notice) => void op.run(async () => { await work(); if (shown.current === project) { await refresh(); op.setNotice(notice()); } else op.setNotice(`${project}: ${notice()}`); })} />}
      <Strangers notes={strangers} busy={op.busy} onBringIn={() => void op.run(async () => { const { imported } = await hubCall<{ imported: number }>({ action: 'memory-bring-in', project, ids: strangers.map((item) => item.id) }); setStrangersLoad((value) => value + 1); await refresh(); op.setNotice(`Brought in ${imported} ${imported === 1 ? 'note' : 'notes'}. Their copies on Google Drive are encrypted with the next sync.`); })} />
      {advanced && <div className="memory-install"><button className="button secondary" disabled={!directory} onClick={() => setInstalling(!installing)}>Enable memory for both CLIs<ArrowUpRight size={14} /></button><span className="ui-hint">Only for CLIs run outside Trace; channels here have memory already.</span></div>}
    </article>
    <MemoryLockSetting driveDirectory={prefs.driveDirectory} onState={setLockState} />
    {installing && <article className="hub-form memory-review"><div className="ui-card-head"><BookOpen aria-hidden="true" /><h3>Review memory installation</h3></div><p className="ui-hint">Channels in Trace already get memory automatically. Install into the project only for CLIs run from other terminals or by teammates who clone it.</p><div className="ui-banner warning"><TriangleAlert aria-hidden="true" /><span>This adds <code>coding-hub-memory</code> to the project’s <code>.mcp.json</code> and <code>.codex/config.toml</code>, and appends a marked handoff instruction to <code>CLAUDE.md</code> and <code>AGENTS.md</code>. Existing files receive backups. Your CLI still controls MCP trust and permissions.</span></div><p className="ui-hint">Project: <code>{directory}</code> · Shared key: <code>{autoKey ?? project}</code>{autoKey && autoKey !== project && <> (the automatic key, so channels in Trace share these notes)</>}</p><button className="button primary" disabled={op.busy || !directory} onClick={() => void op.run(async () => { await hubCall({ action: 'memory-install', directory: directory!, project: autoKey ?? project }); setInstalling(false); op.setNotice('Memory configured for both CLIs. Restart those CLIs and approve the local MCP server in each.'); })}>Install local memory server</button></article>}
    <div className="memory-items-grid"><Decisions project={project} notes={notes} loading={notesLoad.state === 'loading'} refresh={refresh} /><OpenItems project={project} notes={notes} loading={notesLoad.state === 'loading'} refresh={refresh} /></div>
    {conflicts.map((conflict) => <article key={conflict.id} className="ui-card memory-conflict"><div className="ui-card-head"><CircleAlert aria-hidden="true" /><h3>Conflicting handoff</h3></div><div className="memory-columns"><div><h4>Local: {conflict.local.title}</h4><pre className="check-output">{conflict.local.content}</pre></div><div><h4>Drive: {conflict.remote.title}</h4><pre className="check-output">{conflict.remote.content}</pre></div></div><p className="ui-hint">Keep both preserves the local ID, saves the Drive version under a new ID, and backs up the conflicting Drive file. Neither content version is discarded.</p><button className="button primary" disabled={op.busy} onClick={() => void op.run(async () => { await hubCall({ action: 'drive-resolve', project, id: conflict.id, localHash: conflict.localHash, remoteHash: conflict.remoteHash }); setConflicts(await hubCall<MemoryConflict[]>({ action: 'drive-conflicts', project })); await refresh(); op.setNotice('Both versions preserved. Sync can proceed.'); })}>Keep both versions</button></article>)}
    <div className="memory-columns"><form className="hub-form" onSubmit={(e) => { e.preventDefault(); void op.run(async () => { const saved = await hubCall<MemoryNote>({ action: 'memory-write', project, title, content, author: 'human', ...(supersedes ? { supersedes } : {}) }); setHandoff(NO_HANDOFF); await refresh(); setSelected(saved.id); op.setNotice(place === 'undecided' || place === 'kept' ? 'Handoff saved on this computer.' : 'Handoff saved locally. Drive sync will retry if the folder is offline.'); }); }}><div className="ui-card-head"><PenLine aria-hidden="true" /><h3>{supersedes ? 'Save a new revision' : 'Write a handoff'}</h3>{supersedes && <div className="ui-card-actions"><button type="button" className="quiet-button small" onClick={() => setHandoff(NO_HANDOFF)}>Cancel revision</button></div>}</div><label>Title<input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Authentication refactor: validation and next steps" /></label><label>Notes<textarea aria-label="Notes" required maxLength={60000} rows={10} value={content} onChange={(e) => setContent(e.target.value)} placeholder={'Decisions\nChanged files\nChecks completed\nRemaining work\nBlockers'} /></label><small className="ui-hint">Only these notes sync. Terminal logs, credentials, and the database remain local. Numbers after “MRN”, “chart” or “patient” are blanked.</small><button className="button primary" disabled={op.busy}><Plus size={14} />Save handoff</button></form>
      <div className="memory-history"><article className="ui-card memory-handoffs"><div className="ui-card-head"><FileText aria-hidden="true" /><h3>Handoffs</h3><span className="ui-count neutral">{notes.length}</span><div className="ui-card-actions"><button className="button secondary small" disabled={op.busy} onClick={inspectConflicts}>Check for sync conflicts</button></div></div>
        <label className="ui-field memory-search">Search handoffs<input aria-label="Search handoffs" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search titles, notes, authors" /></label>
        {notesLoad.state === 'loading' ? <NotesLoading what="handoffs" />
          : notesLoad.state === 'failed' ? <div className="ui-empty danger" role="alert"><CircleAlert aria-hidden="true" /><h4>Handoffs could not be read</h4><p>{notesLoad.error}</p></div>
          : visibleNotes.length ? <ul className="ui-list memory-notes">{visibleNotes.map((n) => <li key={n.id}><button className={`ui-row extension-row ${selected === n.id ? 'selected' : ''}`} aria-current={selected === n.id ? 'true' : undefined} onClick={() => setSelected(n.id)}><span className="ui-row-main"><strong>{n.title}</strong><small>{n.author} · {new Date(n.createdAt).toLocaleString()}</small></span></button></li>)}</ul>
          : <div className="ui-empty"><BookOpen aria-hidden="true" /><h4>{notes.length ? 'No matching handoffs' : 'No handoffs yet'}</h4><p>{notes.length ? 'Nothing under this key matches the search.' : 'Write one here, or an agent saves one when it finishes.'}</p></div>}
      </article>
      {note && <article className="hub-preview"><h3>{note.title}</h3><span className="muted">{note.author} · {new Date(note.createdAt).toLocaleString()}</span><pre>{note.content}</pre><NoteCommits directory={directory} content={note.content} /><button className="button secondary" onClick={() => setHandoff({ title: note.title, content: note.content, supersedes: note.id, project })}>Revise as a new handoff</button>{note.supersedes && <button className="quiet-button" onClick={() => setSelected(note.supersedes!)}>View previous version</button>}<small className="ui-hint">Revisions preserve the original handoff. Concurrent revisions can coexist; review both before relying on a decision.</small></article>}</div></div>
  </section>;
}

/** Where the workspace is kept, and what the recorded output may hold. */
export function LocalStorageCard() {
  const { storageInfo, persistenceStatus, persistenceError, logError } = useWorkspaceStore(useShallow((s) => ({ storageInfo: s.storageInfo, persistenceStatus: s.persistenceStatus, persistenceError: s.persistenceError, logError: s.logError })));
  return <article className="storage-card ui-card settings-card"><div className="ui-card-head"><Database aria-hidden="true" /><h3>Local storage</h3><span className={`ui-badge dot storage-status ${persistenceStatus} ${persistenceStatus === 'saved' ? 'success' : persistenceStatus === 'error' ? 'danger' : 'neutral'}`}>{persistenceStatus === 'saved' ? 'Workspace saved' : persistenceStatus[0].toUpperCase() + persistenceStatus.slice(1)}</span></div>{storageInfo ? <><dl className="settings-facts"><dt>SQLite database</dt><dd><code>{storageInfo.databasePath}</code></dd><dt>Session output</dt><dd><code>{storageInfo.logsDirectory}</code></dd><dt>Retention</dt><dd>Up to {storageInfo.maxCompletedRuns} completed runs for {storageInfo.retentionDays} days · {storageInfo.maxLogBytes / 1024 / 1024} MiB per run</dd></dl><p className="ui-hint ui-help-line">Saved output holds anything a CLI prints. Memory sync sends curated notes only.<HelpTip label="Help: what is saved" text="Environment variables and what you type are not collected separately." /></p></> : <p className="ui-hint">Local persistence requires a writable storage folder.</p>}{(persistenceError || logError) && <p className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{persistenceError || logError}</span></p>}</article>;
}

/** Your own model rates (Settings → Alerts and budget), each row a model and its four prices per million tokens. */
export function PricingEditor({ rates, onChange }: { rates: PriceRate[]; onChange: (rates: PriceRate[]) => void }) {
  return <div className="pricing-editor">{rates.length ? <div className="usage-table-wrap"><table className="usage-table"><thead><tr><th>Model ID</th><th>Input</th><th>Output</th><th>Cache read</th><th>Cache write</th><th><span className="tr-sr-only">Remove</span></th></tr></thead><tbody>{rates.map((rate, index) => <tr key={index}><td><input aria-label={`Rate model ${index + 1}`} required value={rate.model} onChange={(e) => onChange(rates.map((r, i) => i === index ? { ...r, model: e.target.value } : r))} /></td>{(['input', 'output', 'cacheRead', 'cacheWrite'] as const).map((key) => <td key={key}><input aria-label={`${key} price ${index + 1}`} type="number" min={0} max={10000} step="any" required value={rate[key]} onChange={(e) => onChange(rates.map((r, i) => i === index ? { ...r, [key]: Number(e.target.value) } : r))} /></td>)}<td><button className="icon-button" type="button" aria-label={`Remove price ${index + 1}`} onClick={() => onChange(rates.filter((_, i) => i !== index))}><Trash2 size={14} /></button></td></tr>)}</tbody></table></div> : <div className="ui-empty"><Coins aria-hidden="true" /><h4>No rates of your own</h4><p>Costs are estimated from the published prices.</p></div>}<button className="button secondary" type="button" disabled={rates.length >= 100} onClick={() => onChange([...rates, { model: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }])}><Plus size={14} />Add my own rate</button></div>;
}
