import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RemoteProject } from '../../shared/remote';
import type { DeliveryResult, DeliveryStatus } from '../../shared/productivity';
import type { DirectoryListing, FilePreview, GitCommitDetail, GitCommitFileDiff, GitFileDiff, GitLog, GitStatus } from '../../shared/types';
import type { RemoteAsk, RemoteBackups, RemoteChecks, ShipStepName } from '../../shared/remote-repository';
import { askExpired, changeGroups, diffRows, freshWord, projectName, pullRequestLink, resultWord, rowMark, shipBlock, shipReady, shipStep, sizeWord, whenWord, type Call } from './model';

/**
 * A project's repository, checks and backups on the computer a screen is showing, from a phone or from another computer's tab
 * (docs/reference.md, "Project from a phone or linked computer"). The surface gives `call` (its way to the computer) and what
 * its device may do; every question the computer would ask in a pop-up is asked here instead (Confirm), then answered with the
 * token the computer gave for exactly that action.
 */
export interface WorkSurface {
  call: Call;
  /** Whether this device may steer the computer (a phone may be watch-only); the computer refuses all of it otherwise. */
  canRun: boolean;
  /** The computer's name, for words like "Update Trace on …". */
  computer: string;
  projects: () => Promise<RemoteProject[]>;
  /** The words for a watch-only device (where to turn it on). */
  watchOnly?: string;
}
const message = (error: unknown) => (error as Error)?.message || 'The computer did not accept the request.';

/** Reads from the computer; `null` while loading. A newer read replaces an older one that arrives late. */
function useRead<T>(load: () => Promise<T>, deps: unknown[]): [T | null, string, () => void] {
  const [value, setValue] = useState<T | null>(null); const [error, setError] = useState(''); const [again, setAgain] = useState(0);
  // What was shown for other inputs is dropped at once; a reload of the same read keeps it on screen until the new answer comes.
  useEffect(() => { setValue(null); }, deps);
  useEffect(() => { let live = true; setError(''); load().then((data) => { if (live) setValue(data); }, (reason) => { if (live) { setValue(null); setError(message(reason)); } }); return () => { live = false; }; }, [...deps, again]);
  return [value, error, () => setAgain((count) => count + 1)];
}
function Problem({ error, retry }: { error: string; retry: () => void }) { return <div className="rw-problem" role="alert"><p>{error}</p><button type="button" className="rw-button" onClick={retry}>Retry</button></div>; }
function Note({ children }: { children: ReactNode }) { return <p className="rw-note" role="status">{children}</p>; }

/** What the computer would have asked in its own pop-up, put to the person here. Going ahead sends the token back; Cancel drops it. */
export function Confirm({ ask, go, cancel, done }: { ask: RemoteAsk; go: (token: string) => Promise<unknown>; cancel: () => void; done: (answer: unknown) => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const yes = async () => {
    if (askExpired(ask)) { setError('This question timed out. Ask again to see what it would do now.'); return; }
    setBusy(true); setError('');
    try { done(await go(ask.token)); } catch (reason) { setError(message(reason)); setBusy(false); }
  };
  return <section className="rw-confirm" aria-label={ask.title}>
    <h3>{ask.title}</h3><pre className="rw-detail">{ask.detail}</pre>
    {error && <p className="rw-error" role="alert">{error}</p>}
    <div className="rw-row"><button type="button" className="rw-button primary" disabled={busy} onClick={() => void yes()}>{busy ? 'Working…' : ask.confirm}</button><button type="button" className="rw-button" disabled={busy} onClick={cancel}>Cancel</button></div>
  </section>;
}

export function DiffView({ patch, binary, truncated }: { patch: string; binary: boolean; truncated?: boolean }) {
  if (binary) return <Note>Binary file: a text diff is not available.</Note>;
  const { rows, additions, deletions, combined, hidden } = diffRows(patch);
  if (!rows.length) return <Note>No text differences.</Note>;
  return <div className="rw-diff" role="region" aria-label="Git diff" tabIndex={0}>
    {!combined && <p className="rw-counts"><span className="add">+{additions}</span> <span className="del">−{deletions}</span></p>}
    {truncated && <Note>Only the start of this file is shown.</Note>}
    <pre>{rows.map((row, index) => <span key={index} className={`rw-line ${row.kind}`}>{row.kind === 'hunk' || row.kind === 'notice' ? row.text : `${rowMark(row)} ${row.text}`}{'\n'}</span>)}</pre>
    {hidden > 0 && <Note>{hidden} more rows are not shown. Read the rest on the computer.</Note>}
  </div>;
}

function ChangesView({ call, directory }: { call: Call; directory: string }) {
  const [status, error, reload] = useRead(() => call('repository', { action: 'status', directory }) as Promise<GitStatus>, [directory]);
  const [chosen, setChosen] = useState<{ path: string; area: 'working' | 'staged' | 'untracked' } | null>(null);
  const [diff, diffError] = useRead(() => chosen ? call('repository', { action: 'diff', directory, ...chosen }) as Promise<GitFileDiff> : Promise.resolve(null as never), [directory, chosen?.path, chosen?.area]);
  if (error) return <Problem error={error} retry={reload} />;
  if (!status) return <p className="rw-dim">Reading…</p>;
  const groups = changeGroups(status);
  return <>
    <p className="rw-meta">{status.branch ?? 'No branch'}{status.upstream ? ` · ${status.ahead ?? 0} ahead, ${status.behind ?? 0} behind ${status.upstream}` : ''} · <button type="button" className="rw-link" onClick={() => { setChosen(null); reload(); }}>Refresh</button></p>
    {status.limited && <Note>Showing the first 1,000 changed paths.</Note>}
    {!groups.length && <p className="rw-dim">Nothing has changed: no changes are waiting to be committed.</p>}
    {groups.map((group) => <section key={group.area} aria-label={group.title}><h3 title={group.git}>{group.title}<span className="rw-count">{group.items.length}</span></h3>
      <ul className="rw-list">{group.items.map(({ change, label }) => <li key={change.path}><button type="button" className={`rw-item${chosen?.path === change.path && chosen.area === group.area ? ' selected' : ''}`} aria-pressed={chosen?.path === change.path && chosen.area === group.area} onClick={() => setChosen({ path: change.path, area: group.area })}>
        <strong>{change.path}</strong><small>{change.originalPath ? `${change.originalPath} → ${change.path} · ` : ''}{label}</small></button></li>)}</ul></section>)}
    {chosen && (diffError ? <Problem error={diffError} retry={reload} /> : !diff ? <p className="rw-dim">Reading the diff…</p> : <><h3 className="rw-path">{chosen.path}</h3><DiffView patch={diff.patch} binary={diff.binary} truncated={diff.truncated} />{diff.conflicted && <Note>Merge conflict. Resolve it in the repository on the computer before committing.</Note>}</>)}
  </>;
}

function HistoryView({ call, directory }: { call: Call; directory: string }) {
  const [log, error, reload] = useRead(() => call('repository', { action: 'log', directory }) as Promise<GitLog>, [directory]);
  const [sha, setSha] = useState<string | null>(null); const [file, setFile] = useState<string | null>(null);
  const [detail, detailError] = useRead(() => sha ? call('repository', { action: 'commit', directory, sha }) as Promise<GitCommitDetail> : Promise.resolve(null as never), [directory, sha]);
  const [patch, patchError] = useRead(() => sha && file ? call('repository', { action: 'commit-file', directory, sha, path: file }) as Promise<GitCommitFileDiff> : Promise.resolve(null as never), [directory, sha, file]);
  if (error) return <Problem error={error} retry={reload} />;
  if (!log) return <p className="rw-dim">Reading…</p>;
  if (sha) return <>
    <button type="button" className="rw-button" onClick={() => { setSha(null); setFile(null); }}>Back to history</button>
    {detailError ? <Problem error={detailError} retry={() => setSha(sha)} /> : !detail ? <p className="rw-dim">Reading the commit…</p> : <>
      <h3 className="rw-path">{detail.sha.slice(0, 8)} · {detail.author} · {whenWord(detail.date)}</h3><pre className="rw-detail">{detail.message}</pre>
      {detail.limited && <Note>Only the first files of this commit are listed.</Note>}
      <ul className="rw-list">{detail.files.map((item) => <li key={item.path}><button type="button" className={`rw-item${file === item.path ? ' selected' : ''}`} aria-pressed={file === item.path} onClick={() => setFile(item.path)}><strong>{item.path}</strong><small>{item.originalPath ? `${item.originalPath} → ` : ''}{item.additions === null ? 'Binary' : `+${item.additions} −${item.deletions}`}</small></button></li>)}</ul>
      {file && (patchError ? <Problem error={patchError} retry={() => setFile(file)} /> : !patch ? <p className="rw-dim">Reading the diff…</p> : <DiffView patch={patch.patch} binary={patch.binary} />)}
    </>}
  </>;
  return <>
    <p className="rw-meta">{log.branch ?? 'No branch'} · <button type="button" className="rw-link" onClick={reload}>Refresh</button></p>
    {!log.commits.length && <p className="rw-dim">No commits yet.</p>}
    <ul className="rw-list">{log.commits.map((commit) => <li key={commit.sha}><button type="button" className="rw-item" onClick={() => setSha(commit.sha)}><strong>{commit.subject || '(no message)'}</strong><small>{commit.sha.slice(0, 8)} · {commit.author} · {whenWord(commit.date)}{commit.refs.length ? ` · ${commit.refs.map((ref) => ref.name).join(', ')}` : ''}</small></button></li>)}</ul>
    {log.limited && <Note>Only the newest commits are listed.</Note>}
  </>;
}

function FilesView({ call, directory }: { call: Call; directory: string }) {
  const [path, setPath] = useState(''); const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { setPath(''); setOpen(null); }, [directory]);
  const [list, error, reload] = useRead(() => call('repository', { action: 'files', directory, path }) as Promise<DirectoryListing>, [directory, path]);
  const [file, fileError] = useRead(() => open ? call('repository', { action: 'file', directory, path: open }) as Promise<FilePreview> : Promise.resolve(null as never), [directory, open]);
  const up = () => { setOpen(null); setPath(path.split('/').slice(0, -1).join('/')); };
  if (error) return <Problem error={error} retry={reload} />;
  if (!list) return <p className="rw-dim">Reading…</p>;
  if (open) return <>
    <button type="button" className="rw-button" onClick={() => setOpen(null)}>Back to {path || 'the project folder'}</button><h3 className="rw-path">{open}</h3>
    {fileError ? <Problem error={fileError} retry={() => setOpen(open)} /> : !file ? <p className="rw-dim">Reading…</p> : file.binary || file.text === null ? <Note>This file is not text ({sizeWord(file.size)}).</Note> : <>{file.truncated && <Note>Only the first {sizeWord(1048576)} of {sizeWord(file.size)} is shown.</Note>}<pre className="rw-file" tabIndex={0}>{file.text}</pre></>}
  </>;
  return <>
    <p className="rw-meta"><span className="rw-mono">/{path}</span>{path && <> · <button type="button" className="rw-link" onClick={up}>Up</button></>}</p>
    {!list.entries.length && <p className="rw-dim">This folder is empty.</p>}
    <ul className="rw-list">{list.entries.map((entry) => <li key={entry.path}><button type="button" className="rw-item" disabled={entry.kind === 'symlink' || entry.kind === 'other'} onClick={() => entry.kind === 'directory' ? setPath(entry.path) : setOpen(entry.path)}><strong>{entry.name}{entry.kind === 'directory' ? '/' : ''}</strong>{entry.kind === 'symlink' && <small>Link: not opened here</small>}</button></li>)}</ul>
    {list.limited && <Note>Only the first entries of this folder are listed.</Note>}
  </>;
}

const STEPS: { step: ShipStepName; label: string }[] = [{ step: 'stage', label: 'Include' }, { step: 'unstage', label: 'Take out' }, { step: 'commit', label: 'Commit' }, { step: 'push', label: 'Push' }, { step: 'pr', label: 'Pull request' }];
function ShipView({ call, directory }: { call: Call; directory: string }) {
  const [state, error, reload] = useRead(() => call('repository', { action: 'ship-status', directory }) as Promise<DeliveryStatus>, [directory]);
  const [step, setStep] = useState<ShipStepName>('commit'); const [paths, setPaths] = useState<string[]>([]);
  const [note, setNote] = useState(''); const [remote, setRemote] = useState(''); const [title, setTitle] = useState(''); const [body, setBody] = useState(''); const [base, setBase] = useState(''); const [draft, setDraft] = useState(true);
  const [pending, setPending] = useState<{ ask: RemoteAsk; request: Record<string, unknown> } | null>(null); const [result, setResult] = useState<DeliveryResult | null>(null); const [problem, setProblem] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { setPaths([]); setPending(null); setResult(null); }, [directory]);
  if (error) return <Problem error={error} retry={reload} />;
  if (!state) return <p className="rw-dim">Reading…</p>;
  const form = { paths, message: note, remote: remote || state.remotes[0] || '', title, body, base: base || state.defaultBranch || '', draft };
  const chosen = shipStep(step, form); const block = shipBlock(state, step);
  const files = step === 'unstage' ? state.staged : state.unstaged;
  const review = async () => { setBusy(true); setProblem(''); setResult(null); try { const request = { directory, ...chosen }; setPending({ ask: await call('repository', { action: 'ship-ask', ...request }) as RemoteAsk, request }); } catch (reason) { setProblem(message(reason)); } finally { setBusy(false); } };
  const link = pullRequestLink(result?.url);
  return <>
    <p className="rw-meta">{state.branch ?? 'No branch'}{state.upstream ? ` · ${state.ahead ?? 0} ahead, ${state.behind ?? 0} behind ${state.upstream}` : ''} · {state.staged.length} included · {state.unstaged.length} not included · <button type="button" className="rw-link" onClick={reload}>Refresh</button></p>
    <div className="rw-tabs" role="group" aria-label="Ship step">{STEPS.map((item) => <button key={item.step} type="button" aria-pressed={step === item.step} className={step === item.step ? 'active' : ''} onClick={() => { setStep(item.step); setPaths([]); setPending(null); setProblem(''); }}>{item.label}</button>)}</div>
    {block ? <Note>{block}</Note> : <>
      {(step === 'stage' || step === 'unstage') && <fieldset className="rw-field"><legend>{step === 'stage' ? 'Files to include in the commit' : 'Files to take out of the commit'}</legend>{files.map((file) => <label key={file} className="rw-check"><input type="checkbox" checked={paths.includes(file)} onChange={(event) => setPaths(event.target.checked ? [...paths, file] : paths.filter((item) => item !== file))} /><span>{file}</span></label>)}</fieldset>}
      {step === 'commit' && <label className="rw-field">Message<textarea rows={3} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} /></label>}
      {step === 'push' && <label className="rw-field">Remote<select value={form.remote} onChange={(event) => setRemote(event.target.value)}>{state.remotes.map((name) => <option key={name}>{name}</option>)}</select></label>}
      {step === 'pr' && <><label className="rw-field">Title<input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} /></label><label className="rw-field">Description<textarea rows={4} maxLength={10000} value={body} onChange={(event) => setBody(event.target.value)} /></label><label className="rw-field">Into branch<input value={form.base} maxLength={150} onChange={(event) => setBase(event.target.value)} /></label><label className="rw-check"><input type="checkbox" checked={draft} onChange={(event) => setDraft(event.target.checked)} /><span>Open it as a draft</span></label></>}
      <div className="rw-row"><button type="button" className="rw-button primary" disabled={busy || !shipReady(chosen)} onClick={() => void review()}>Review</button></div>
    </>}
    {problem && <p className="rw-error" role="alert">{problem}</p>}
    {pending && <Confirm ask={pending.ask} cancel={() => setPending(null)} go={(token) => call('repository', { action: 'ship', ...pending.request, token })} done={(answer) => { setPending(null); setResult(answer as DeliveryResult); setPaths([]); setNote(''); reload(); }} />}
    {result && <section className="rw-result" role="status"><h3>Done</h3><pre className="rw-detail">{result.output}</pre>{link && <p><a href={link} target="_blank" rel="noopener noreferrer">{link}</a></p>}</section>}
  </>;
}

function ChecksView({ call }: { call: Call }) {
  const [data, error, reload] = useRead(() => call('checks', { action: 'list' }) as Promise<RemoteChecks>, []);
  const [pending, setPending] = useState<{ ask: RemoteAsk; id: string } | null>(null); const [problem, setProblem] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const running = Boolean(data?.running); const reloadRef = useRef(reload); reloadRef.current = reload;
  // A run goes on after its answer: the list is read again every few seconds while one runs, and only then.
  useEffect(() => { if (!running) return; const timer = setInterval(() => reloadRef.current(), 4000); return () => clearInterval(timer); }, [running]);
  const act = async (body: unknown) => { setProblem(''); try { await call('checks', body); } catch (reason) { setProblem(message(reason)); } reload(); };
  const ask = async (id: string) => { setProblem(''); try { setPending({ ask: await call('checks', { action: 'ask', id }) as RemoteAsk, id }); } catch (reason) { setProblem(message(reason)); } };
  if (error) return <Problem error={error} retry={reload} />;
  if (!data) return <p className="rw-dim">Reading…</p>;
  return <>
    {data.failure && <p className="rw-error" role="alert">{data.failure}</p>}{problem && <p className="rw-error" role="alert">{problem}</p>}
    {running && <Note>Checks are running on the computer. <button type="button" className="rw-link" onClick={() => void act({ action: 'cancel' })}>Cancel the run</button></Note>}
    <h3>Profiles</h3>{!data.profiles.length && <p className="rw-dim">No check profiles yet. Make one in Settings on the computer.</p>}
    <ul className="rw-list">{data.profiles.map((profile) => <li key={profile.id} className="rw-card"><strong>{profile.name}</strong><small className="rw-mono">{profile.directory}</small><small>{profile.steps.map((step) => step.label).join(' → ')}</small><div className="rw-row"><button type="button" className="rw-button" disabled={running} onClick={() => void ask(profile.id)}>Run</button></div></li>)}</ul>
    {pending && <Confirm ask={pending.ask} cancel={() => setPending(null)} go={(token) => call('checks', { action: 'run', id: pending.id, token })} done={() => { setPending(null); reload(); }} />}
    <h3>Results</h3>{!data.results.length && <p className="rw-dim">No results yet.</p>}
    <ul className="rw-list">{data.results.map((result) => <li key={result.id} className="rw-card"><button type="button" className="rw-item" aria-expanded={open === result.id} onClick={() => setOpen(open === result.id ? null : result.id)}><strong className={result.passed ? 'rw-pass' : 'rw-fail'}>{resultWord(result)} · {result.profileName}</strong><small>{whenWord(result.endedAt || result.startedAt)}{freshWord(data.fresh[result.id]) ? ` · ${freshWord(data.fresh[result.id])}` : ''}</small></button>
      {open === result.id && result.steps.map((step, index) => <div key={index}><p className="rw-meta">{step.label}: {step.timedOut ? 'timed out' : step.exitCode === 0 ? 'passed' : `exit ${step.exitCode ?? '?'}`}</p>{step.output && <pre className="rw-file" tabIndex={0}>{step.output}</pre>}{step.truncated && <Note>Only the end of the output is shown.</Note>}</div>)}</li>)}</ul>
  </>;
}

function BackupsView({ call }: { call: Call }) {
  const [data, error, reload] = useRead(() => call('backups', { action: 'list' }) as Promise<RemoteBackups>, []);
  const [pending, setPending] = useState<{ ask: RemoteAsk; op: 'restore' | 'delete'; id: string } | null>(null); const [problem, setProblem] = useState(''); const [done, setDone] = useState(''); const [logs, setLogs] = useState(false); const [busy, setBusy] = useState(false);
  const ask = async (op: 'restore' | 'delete', id: string) => { setProblem(''); setDone(''); try { setPending({ ask: await call('backups', { action: 'ask', op, id }) as RemoteAsk, op, id }); } catch (reason) { setProblem(message(reason)); } };
  const create = async () => { setBusy(true); setProblem(''); setDone(''); try { await call('backups', { action: 'create', includeLogs: logs }); setDone('Backup made.'); } catch (reason) { setProblem(message(reason)); } finally { setBusy(false); reload(); } };
  if (error) return <Problem error={error} retry={reload} />;
  if (!data) return <p className="rw-dim">Reading…</p>;
  return <>
    {data.restartRequired && <Note>A restored copy waits to be used. Restart Trace on the computer to use it.</Note>}
    {problem && <p className="rw-error" role="alert">{problem}</p>}{done && <Note>{done}</Note>}
    <div className="rw-row"><button type="button" className="rw-button primary" disabled={busy} onClick={() => void create()}>{busy ? 'Backing up…' : 'Back up now'}</button><label className="rw-check"><input type="checkbox" checked={logs} onChange={(event) => setLogs(event.target.checked)} /><span>Include session logs</span></label></div>
    {!data.backups.length && <p className="rw-dim">No backups on the computer yet.</p>}
    <ul className="rw-list">{data.backups.map((backup) => <li key={backup.id} className="rw-card"><strong>{whenWord(backup.createdAt)}</strong><small>{backup.files} files · {sizeWord(backup.bytes)} · Trace {backup.appVersion}{backup.includesLogs ? ' · with logs' : ''}</small><div className="rw-row"><button type="button" className="rw-button" onClick={() => void ask('restore', backup.id)}>Restore</button><button type="button" className="rw-button danger" onClick={() => void ask('delete', backup.id)}>Delete</button></div></li>)}</ul>
    {pending && <Confirm ask={pending.ask} cancel={() => setPending(null)} go={(token) => call('backups', { action: 'do', op: pending.op, id: pending.id, token })} done={() => { setPending(null); setDone(pending.op === 'restore' ? 'Restored. Restart Trace on the computer to use the restored copy.' : 'Deleted.'); reload(); }} />}
    <p className="rw-dim">Exporting a backup to a file and importing one use the computer’s file dialogs: do those on the computer, in Settings → Backup and data.</p>
  </>;
}

type Section = 'changes' | 'history' | 'files' | 'ship' | 'checks' | 'backups';
const SECTIONS: { id: Section; label: string; project: boolean }[] = [{ id: 'changes', label: 'Changes', project: true }, { id: 'history', label: 'History', project: true }, { id: 'files', label: 'Files', project: true }, { id: 'ship', label: 'Ship', project: true }, { id: 'checks', label: 'Checks', project: false }, { id: 'backups', label: 'Backups', project: false }];

export function ProjectWork({ surface }: { surface: WorkSurface }) {
  const { call, canRun, computer } = surface;
  const [projects, setProjects] = useState<RemoteProject[] | null>(null); const [error, setError] = useState(''); const [directory, setDirectory] = useState(''); const [section, setSection] = useState<Section>('changes'); const [again, setAgain] = useState(0);
  useEffect(() => { if (!canRun) return; let live = true; surface.projects().then((list) => { if (!live) return; setProjects(list); setError(''); setDirectory((now) => list.some((item) => item.directory === now) ? now : list.find((item) => item.open)?.directory ?? list[0]?.directory ?? ''); }, (reason) => { if (live) setError(message(reason)); }); return () => { live = false; }; }, [canRun, again]);
  if (!canRun) return <p className="rw-dim rw-locked">{surface.watchOnly ?? 'Looking at a project needs permission to start and stop agents.'}</p>;
  if (error) return <Problem error={error} retry={() => setAgain((count) => count + 1)} />;
  if (!projects) return <p className="rw-dim">Reading {computer}’s projects…</p>;
  const needsProject = SECTIONS.find((item) => item.id === section)!.project;
  return <div className="rw">
    <div className="rw-tabs" role="tablist" aria-label={`Project on ${computer}`}>{SECTIONS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={section === item.id} className={section === item.id ? 'active' : ''} onClick={() => setSection(item.id)}>{item.label}</button>)}</div>
    {needsProject && (projects.length ? <label className="rw-field">Project<select value={directory} onChange={(event) => setDirectory(event.target.value)}>{projects.map((project) => <option key={project.directory} value={project.directory} title={project.directory}>{projectName(project)}</option>)}</select><small className="rw-mono">{directory}</small></label> : <p className="rw-dim">{computer} lists no projects. Open one in Trace there first.</p>)}
    {(!needsProject || directory) && <div className="rw-body" key={`${section}:${needsProject ? directory : ''}`}>
      {section === 'changes' ? <ChangesView call={call} directory={directory} /> : section === 'history' ? <HistoryView call={call} directory={directory} /> : section === 'files' ? <FilesView call={call} directory={directory} /> : section === 'ship' ? <ShipView call={call} directory={directory} /> : section === 'checks' ? <ChecksView call={call} /> : <BackupsView call={call} />}
    </div>}
  </div>;
}
