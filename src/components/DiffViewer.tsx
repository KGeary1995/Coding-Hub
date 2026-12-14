import { Fragment, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { ArrowRight, CircleAlert, CircleCheck, FileBox, GitBranch, GitCompareArrows, Info, LoaderCircle, Minus, Plus, Search, TriangleAlert } from 'lucide-react';
import type { Delivery } from './GitDeliveryPanel';
import { readableRows, splitRows } from '../../shared/diff-parser';
import type { DiffArea, GitChange, GitFileDiff, GitStatus, RepositoryContext } from '../../shared/types';
import { parseDiff, type DiffRow } from '../../shared/diff-parser';
import type { ReviewComment } from '../state/review-comments';
import { CommentButton, CommentForm, CommentNote, ReviewBar } from './ReviewComments';

interface Selection { path: string; area: DiffArea }
/**
 * The three groups in plain words (the owner's choice of 2026-12-12), each with Git's own term in its tooltip, and the
 * short word a file's row and the diff's badge use.
 */
export const groups: { area: DiffArea; title: string; git: string; short: string }[] = [{ area: 'working', title: 'Not included yet', git: 'Unstaged', short: 'Not included' }, { area: 'staged', title: 'Included in the commit', git: 'Staged', short: 'Included' }, { area: 'untracked', title: 'New files', git: 'Untracked', short: 'New file' }];
function includes(change: GitChange, area: DiffArea) { return area === 'untracked' ? change.untracked : !change.untracked && (area === 'staged' ? change.indexStatus : change.worktreeStatus) !== ' '; }
function statusLabel(change: GitChange, area: DiffArea) {
  if (change.conflicted) return 'Conflict';
  const letter = area === 'staged' ? change.indexStatus : change.worktreeStatus;
  return ({ M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', '?': 'New file' } as Record<string, string>)[letter] ?? letter;
}
/** The same folder, whatever the separators, case or trailing slash: the Git root line shows only when it differs. */
const folderKey = (value: string) => value.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
const samePath = (a: string, b: string) => folderKey(a) === folderKey(b);
/**
 * A file row's name: its path and status as shown, then the group in words when the status does not already say it, so a
 * person who speaks what they see ("src/app.ts") reaches it (WCAG 2.5.3). The status letter is drawn, not read.
 */
export function changeLabel(path: string, status: string, group: string) { return [path, status, group !== status ? group : ''].filter(Boolean).join(', '); }
/** The next line's index for an arrow key in the diff (Up, Down, Home, End), or null for any other key. */
export function nextLine(at: number, count: number, key: string): number | null {
  if (!count) return null;
  return key === 'Home' ? 0 : key === 'End' ? count - 1 : key === 'ArrowDown' ? Math.min(count - 1, at + 1) : key === 'ArrowUp' ? Math.max(0, at - 1) : null;
}
/** Diff rows drawn at first, and added by Show more lines: a long diff is not thousands of rows drawn at once (up to MAX_ROWS). */
export const ROW_PAGE = 500; const MAX_ROWS = 4000;
/** How many rows to draw: the file's own limit, stretched to the last row holding a comment so no comment is hidden (`commented`: row indexes). */
export const drawnCount = (limit: number, commented: readonly number[]) => Math.min(MAX_ROWS, commented.reduce((most, index) => Math.max(most, index + 1), limit));
/** The badge tone of a status letter: added and new are green, deleted and conflicted red, the rest need a look. */
const letterTone = (letter: string) => ({ '!': 'danger', D: 'danger', A: 'success', '?': 'success', R: 'accent', C: 'accent' } as Record<string, string>)[letter] ?? 'warning';

/**
 * Changes' file list and diff. The list also stages (1.31.3): + stages a file, − unstages it, and each group stages or
 * unstages all of its files, through the page's delivery reading (its fingerprint), so there is one list, not two.
 */
export function DiffViewer({ repository, revision, delivery }: { repository: RepositoryContext; revision: number; delivery?: Delivery }) {
  const [filter, setFilter] = useState(''); const [split, setSplit] = useState(false); const [wrap, setWrap] = useState(false);
  /** Git's header lines (diff --git, index, ---, +++ and raw @@ ranges): one step away, as the technical layer is. */
  const [header, setHeader] = useState(false);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [statusRevision, setStatusRevision] = useState(0);
  /** Comments on lines of this repository's diffs, kept while Changes is open, and the line one is being written on (1.32.2). */
  const [comments, setComments] = useState<ReviewComment[]>([]); const [drafting, setDrafting] = useState<string | null>(null);
  /** The rows drawn so far per file (going to another file and back keeps them), and the line whose comment button Tab reaches (the arrow keys move it). */
  const [limits, setLimits] = useState<Record<string, number>>({}); const [roving, setRoving] = useState<string | null>(null);
  const fileKey = selected ? JSON.stringify([repository.id, selected.area, selected.path]) : ''; const limit = limits[fileKey] ?? ROW_PAGE;
  useEffect(() => { setRoving(null); }, [selected]);
  useEffect(() => {
    let cancelled = false; setError(null); setStatus(null); setDiff(null);
    void window.codingHub!.gitStatus({ repositoryId: repository.id }).then((result) => {
      if (cancelled) return;
      if (!result.ok) { setError(result.error.message); return; }
      setStatus(result.value); setStatusRevision((value) => value + 1);
      setSelected((current) => current && result.value.changes.some((item) => item.path === current.path && includes(item, current.area)) ? current : groups.flatMap(({ area }) => result.value.changes.filter((item) => includes(item, area)).map((item) => ({ path: item.path, area })))[0] ?? null);
    }).catch(() => { if (!cancelled) setError('Git status could not be loaded.'); });
    return () => { cancelled = true; };
  }, [repository.id, revision]);
  useEffect(() => {
    if (!selected || !status) return;
    let cancelled = false; setDiff(null); setDiffError(null);
    void window.codingHub!.gitDiff({ repositoryId: repository.id, ...selected }).then((result) => {
      if (cancelled) return;
      if (result.ok) setDiff(result.value); else setDiffError(result.error.message);
    }).catch(() => { if (!cancelled) setDiffError('The diff could not be loaded.'); });
    return () => { cancelled = true; };
  }, [repository.id, selected, status, statusRevision]);
  const parsed = useMemo(() => parseDiff(diff?.patch ?? ''), [diff?.patch]); const rows = useMemo(() => readableRows(parsed.rows, header), [parsed.rows, header]);
  const change = status?.changes.find((item) => item.path === selected?.path);
  /** Where a row's comments hang: its new line, or its old one for a removed line. Header and notice rows take none. */
  const anchor = (row: DiffRow) => { const line = row.kind === 'deletion' ? row.oldLine : row.newLine ?? row.oldLine; return line === null || !selected ? null : { key: `${selected.path}:${row.kind === 'deletion' ? '-' : '+'}${line}`, line, removed: row.kind === 'deletion' }; };
  const labelOf = (line: number, removed: boolean) => `${selected?.path} line ${line}${removed ? ' (removed)' : ''}`;
  const commented = rows.flatMap((row, index) => { const at = anchor(row); return at && comments.some((comment) => comment.path === selected?.path && comment.line === at.line && comment.removed === at.removed) ? [index] : []; });
  const drawn = rows.slice(0, drawnCount(limit, commented)); const lineKeys = split ? [] : drawn.map(anchor).flatMap((at) => at ? [at.key] : []);
  const tabLine = roving && lineKeys.includes(roving) ? roving : lineKeys[0];
  function moveLine(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement; if (!target.classList.contains('diff-comment-add')) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.diff-comment-add')]; const next = nextLine(all.indexOf(target as HTMLButtonElement), all.length, event.key);
    if (next === null) return; event.preventDefault(); all[next].focus();
  }
  if (error) return <div className="repository-empty repository-message ui-card ui-empty danger" role="alert"><CircleAlert size={34} /><h2>Git review unavailable</h2><p className="error-message">{error}</p></div>;
  if (!status) return <div className="repository-empty repository-message ui-card ui-empty" role="status"><LoaderCircle size={34} className="spin" /><p>Reading Git status…</p></div>;
  return <><div className="git-context"><span className="ui-badge neutral"><GitBranch size={12} />{status.branch ?? (status.head ? <span title={`Detached HEAD at ${status.head.slice(0, 8)}`}>No branch</span> : 'No branch')}</span>{!samePath(status.root, repository.directory) && <code title={status.root}>Git root: {status.root}</code>}{!status.head && <span className="ui-badge warning" title="Initial commit pending">No commits yet</span>}{delivery?.state && <button type="button" className="quiet-button small tr-jump-ship" onClick={() => { document.getElementById('tr-ship')?.scrollIntoView({ block: 'start' }); document.getElementById('tr-ship-message')?.focus({ preventScroll: true }); }}>{delivery.state.staged.length ? `Commit ${delivery.state.staged.length} included ${delivery.state.staged.length === 1 ? 'file' : 'files'}` : 'Go to commit'}</button>}</div>{status.limited && <div className="ui-banner info"><Info size={16} /><span>Showing the first 1,000 changed paths. Use your local Git tools for the complete list.</span></div>}{!status.changes.length ? <div className="repository-empty repository-message ui-card ui-empty clean-worktree"><CircleCheck size={36} /><h2>Nothing has changed</h2><p>No changes are waiting to be committed in this repository.</p></div> : <div className="repository-workbench diff-workbench ui-card"><aside className="repository-sidebar"><header><h2>Change review</h2><small>{status.changes.length} changed {status.changes.length === 1 ? 'file' : 'files'}</small></header><label className="change-filter"><Search size={13} aria-hidden="true" /><input aria-label="Filter changed files" placeholder="Filter files" value={filter} onChange={(event) => setFilter(event.target.value)} /></label><div className="repository-list-scroll">{groups.map(({ area, title, git, short }) => {
    const changes = status.changes.filter((item) => includes(item, area) && (!filter.trim() || item.path.toLowerCase().includes(filter.trim().toLowerCase())));
    // What this group's button and each row's button do, and the files the delivery reading can act on (it lists the same paths).
    const stage = area !== 'staged'; const ready = delivery?.state ? (stage ? delivery.state.unstaged : delivery.state.staged) : [];
    const actionable = changes.filter((item) => ready.includes(item.path)).map((item) => item.path);
    const act = (paths: string[]) => void delivery?.run({ action: stage ? 'stage' : 'unstage', paths });
    if (filter.trim() && !changes.length) return null;
    return <section className="change-group" key={area}><h3><span title={`In Git: ${git}`}>{title}</span><span className="ui-count neutral">{changes.length}</span>{delivery && actionable.length > 0 && <button type="button" className="quiet-button small change-group-action" title={stage ? 'Stage all' : 'Unstage all'} disabled={delivery.busy} onClick={() => act(actionable)}>{stage ? 'Include all' : 'Take all out'}</button>}</h3><div className="ui-list">{changes.map((item) => { const letter = item.conflicted ? '!' : area === 'untracked' ? '?' : area === 'staged' ? item.indexStatus : item.worktreeStatus;
      return <div className="change-item" key={item.path}><button className={`change-entry ui-row ${selected?.path === item.path && selected.area === area ? 'selected' : ''}`} aria-label={changeLabel(item.path, `${statusLabel(item, area)}${item.submodule ? ' · Submodule' : ''}`, short)} aria-pressed={selected?.path === item.path && selected.area === area} onClick={() => setSelected({ path: item.path, area })} title={item.originalPath ? `${item.originalPath} → ${item.path}` : item.path}><span className={`change-letter ui-badge ${letterTone(letter)}`} data-letter={letter} aria-hidden="true" /><span className="ui-row-main"><strong>{item.path}</strong>{' '}<small>{statusLabel(item, area)}{item.submodule ? ' · Submodule' : ''}</small></span></button>{delivery && ready.includes(item.path) && <button type="button" className="icon-button change-stage" aria-label={`${stage ? 'Include' : 'Take out'} ${item.path}`} title={stage ? 'Include in the commit (stage)' : 'Take out of the commit (unstage)'} disabled={delivery.busy} onClick={() => act([item.path])}>{stage ? <Plus size={14} /> : <Minus size={14} />}</button>}</div>; })}</div></section>;
  })}</div><footer className="ui-hint">Refresh for the latest agent edits</footer></aside><article className="file-preview"><ReviewBar root={status.root} comments={comments} onSent={() => setComments([])} onClear={() => setComments([])} /><header className="code-heading"><h2 title={selected?.path}><GitCompareArrows size={16} /><span>{selected?.path ?? 'Select a change'}</span></h2>{diff && !diff.binary && !parsed.combined && <span className="diff-counts"><span>+{parsed.additions}</span><span>−{parsed.deletions}</span></span>}<span className="review-badge ui-badge neutral" title={groups.find((group) => group.area === selected?.area)?.git}>{groups.find((group) => group.area === selected?.area)?.short ?? 'New file'}</span>{diff && !diff.binary && !parsed.combined && <span className="diff-view-controls"><span className="tr-seg" role="group" aria-label="Diff layout"><button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>Unified</button><button type="button" aria-pressed={split} onClick={() => setSplit(true)}>Split</button></span><button type="button" className="quiet-button small" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>Wrap</button><button type="button" className="quiet-button small" aria-pressed={header} title="Show Git's header lines (diff --git, index, ---, +++ and @@ ranges)" onClick={() => setHeader(!header)}>Git header</button></span>}</header>{change?.originalPath && <div className="rename-detail"><span>{change.originalPath}</span><ArrowRight size={12} /><span>{change.path}</span></div>}{diff?.conflicted && <div className="ui-banner warning"><TriangleAlert aria-hidden="true" /><span>Merge conflict. Resolve the conflict markers in your repository before committing.</span></div>}{(diff?.truncated || parsed.rows.length > 4000 || parsed.combined) && <div className="ui-banner info"><Info size={16} /><span>{diff?.truncated && 'Untracked preview limited to the first 1 MiB. '}{parsed.rows.length > 4000 && 'Showing the first 4,000 diff rows. '}{parsed.combined && 'Combined merge diff: raw parent prefixes are preserved.'}</span></div>}{diffError ? <div className="repository-empty ui-empty danger" role="alert"><CircleAlert size={34} /><h2>Diff unavailable</h2><p className="error-message">{diffError}</p></div> : !diff ? <div className="repository-empty ui-empty" role="status"><LoaderCircle size={34} className="spin" /><p>Loading diff…</p></div> : diff.binary ? <div className="repository-empty ui-empty"><FileBox size={34} /><h2>Binary file changed</h2><p>A text diff is unavailable for this file.</p></div> : !diff.patch ? <div className="repository-empty ui-empty"><FileBox size={34} /><h2>No text differences</h2><p>This entry may represent metadata or an empty file.</p></div> : <div className={`diff-code${wrap ? ' wrap' : ''}${split ? ' split' : ''}`} role="region" aria-label="Git diff" onKeyDown={moveLine} onFocus={(event) => { const line = (event.target as HTMLElement).dataset.line; if (line) setRoving(line); }}><span id="diff-line-keys" className="tr-sr-only">Up and Down arrows move between lines.</span>{split
    // Split: what was on the left, what is now on the right, a removed line beside the line that took its place.
    ? splitRows(drawn).map((pair, index) => 'full' in pair ? <div className={`diff-line ${pair.full.kind}`} key={index}><code>{pair.full.text || ' '}</code></div>
      : <div className="diff-pair" key={index}>{[pair.left, pair.right].map((row, side) => <div className={`diff-line ${row ? row.kind : 'empty'}`} key={side}><span className="line-number">{row ? (side ? row.newLine : row.oldLine) : ''}</span><span className="diff-prefix">{row?.kind === 'addition' ? '+' : row?.kind === 'deletion' ? '−' : ''}</span><code>{row ? row.text || ' ' : ' '}</code></div>)}</div>)
    // Unified: each line can take a comment for the agent, kept under it until sent (1.32.2).
    : drawn.map((row, index) => { const at = anchor(row); const here = at ? comments.filter((comment) => comment.path === selected?.path && comment.line === at.line && comment.removed === at.removed) : [];
      return <Fragment key={index}><div className={`diff-line ${row.kind}`}>{at ? <CommentButton label={labelOf(at.line, at.removed)} tabIndex={at.key === tabLine ? 0 : -1} line={at.key} describedBy="diff-line-keys" onClick={() => setDrafting(at.key)} /> : <span className="diff-comment-gap" />}<span className="line-number">{row.oldLine}</span><span className="line-number">{row.newLine}</span><span className="diff-prefix">{row.kind === 'addition' ? '+' : row.kind === 'deletion' ? '−' : ''}</span><code>{row.text || ' '}</code></div>
        {here.map((comment) => <CommentNote key={comment.id} comment={comment} onRemove={() => setComments(comments.filter((item) => item.id !== comment.id))} />)}
        {at && drafting === at.key && <CommentForm label={labelOf(at.line, at.removed)} onCancel={() => setDrafting(null)} onAdd={(note) => { setComments([...comments, { id: crypto.randomUUID(), path: selected!.path, line: at.line, removed: at.removed, code: row.text, note }]); setDrafting(null); }} />}</Fragment>; })}</div>}{diff?.patch && !diff.binary && drawn.length < Math.min(rows.length, MAX_ROWS) && <button type="button" className="quiet-button small tr-diff-more" onClick={() => setLimits({ ...limits, [fileKey]: drawn.length + ROW_PAGE })}>Show {Math.min(ROW_PAGE, Math.min(rows.length, MAX_ROWS) - drawn.length)} more lines ({Math.min(rows.length, MAX_ROWS) - drawn.length} not shown yet)</button>}</article></div>}</>;
}
