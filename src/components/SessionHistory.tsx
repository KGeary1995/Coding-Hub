import { NativeHistory } from './NativeHistory';
import { createElement, lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { History, Info, LifeBuoy, RefreshCw, FileText, Rows3, Search, SearchX, TerminalSquare, TriangleAlert, CircleAlert } from 'lucide-react';
import type { RunLog, Session, SessionHistoryRun } from '../../shared/types';
import { useWorkspaceStore } from '../state/workspace-store';
import { showAdded } from '../state/sidebar';
import { ENGINE_ICONS } from './tile/engine-icons';
import { DEFAULT_TITLES, folderName, pathTail } from '../../shared/channel-name';
import { DEFAULT_MODEL } from '../../shared/model-name';
import { channelNameNow } from '../state/channel-names';
import { channelNumber } from '../state/workspace-store';
import { makeRoom } from '../runtime/finish-channel';
// Loaded when Failed runs opens, as the Workflow center was: Session history is in the window's start-up bundle.
const Recovery = lazy(() => import('./WorkflowCenter').then((module) => ({ default: module.Recovery })));

function date(value: string) { return new Date(value).toLocaleString(); }
/**
 * Saved output as shown: a terminal's blank rows before the first line with text and after the last are left out, so a run
 * whose screen was mostly empty opens on its words, not on an empty box (42 blank rows first, in the 2026-12 audit).
 */
export function visibleOutput(text: string) { return text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd(); }
function bytes(value: number) { return value < 1024 ? `${value} B` : `${(value / 1024).toFixed(1)} KiB`; }
/** A run's status as a badge: a word in sentence case and its state colour. An active run is "Working" in its engine's colour, as a channel is. */
const STATUS: Record<SessionHistoryRun['status'], { word: string; tone: string }> = { running: { word: 'Running now', tone: '' }, completed: { word: 'Completed', tone: 'success' }, interrupted: { word: 'Interrupted', tone: 'limit' } };
/** A run's badge, the same in the list and in its record. One that ended with an error shows its exit code in red: green "Completed" read as a success. */
export function runBadge(run: Pick<SessionHistoryRun, 'status' | 'exitCode' | 'engine'>) { const status = STATUS[run.status]; return run.status === 'completed' && run.exitCode ? { word: `Exit ${run.exitCode}`, tone: 'danger' } : { word: status.word, tone: status.tone || run.engine }; }

/**
 * What a run is called in the list: its channel (number and name) while that channel is still in the workspace, else the
 * engine's name, and always the project folder it ran in, so runs of one engine can be told apart.
 */
export function runTitle(run: Pick<SessionHistoryRun, 'sessionId' | 'engine' | 'cwd'>, sessions: Session[]): { title: string; folder: string } {
  const session = sessions.find((item) => item.id === run.sessionId); const number = session ? channelNumber(sessions, session.id) : 0;
  return { title: session && number ? `CH${number} · ${channelNameNow(session)}` : DEFAULT_TITLES[run.engine], folder: folderName(run.cwd) };
}
/** The filter above the list: words in the run's title, folder, path, engine, model or date. */
export function runMatches(run: SessionHistoryRun, sessions: Session[], query: string): boolean {
  const words = query.trim().toLowerCase(); if (!words) return true; const { title, folder } = runTitle(run, sessions);
  return [title, folder, run.cwd, DEFAULT_TITLES[run.engine], run.config.model, date(run.startedAt)].join(' ').toLowerCase().includes(words);
}

export function SessionHistory() {
  // Kept in the store so Open log and the command menu can open Failed runs; back to the runs when the page is left.
  const mode = useWorkspaceStore((state) => state.historyMode); const setMode = (historyMode: 'runs' | 'native' | 'failed') => useWorkspaceStore.setState({ historyMode });
  useEffect(() => () => useWorkspaceStore.setState({ historyMode: 'runs' }), []);
  const [runs, setRuns] = useState<SessionHistoryRun[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [log, setLog] = useState<RunLog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [confirmRestore, setConfirmRestore] = useState(false); const [query, setQuery] = useState('');
  const sessions = useWorkspaceStore((state) => state.sessions);
  const refresh = useCallback(async () => {
    if (!window.codingHub) { setError('Session history is available in the desktop app.'); return; }
    setLoading(true);
    try {
      const result = await window.codingHub.listHistory();
      if (!result.ok) { setError(result.error.message); return; }
      setError(null); setRuns(result.value);
      setSelected((current) => result.value.some((run) => run.runId === current) ? current : result.value[0]?.runId ?? null);
      setRevision((value) => value + 1);
    } catch { setError('Local session history could not be loaded.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!selected || !window.codingHub) return;
    let cancelled = false;
    setLog(null); setLogError(null);
    void window.codingHub.readRunLog({ runId: selected }).then((result) => {
      if (cancelled) return;
      if (result.ok) setLog(result.value); else setLogError(result.error.message);
    }).catch(() => { if (!cancelled) setLogError('The saved output could not be loaded.'); });
    return () => { cancelled = true; };
  }, [selected, revision]);
  const run = runs.find((item) => item.runId === selected); const shown = runs.filter((item) => runMatches(item, sessions, query));
  if (mode === 'native') return <NativeHistory onBack={() => setMode('runs')} />;
  if (mode === 'failed') return <section className="ui-page wide workbench-page failed-runs">
    <header className="ui-page-head"><span className="ui-page-icon" aria-hidden="true"><LifeBuoy /></span><div><h1>Failed runs</h1><p>Check a channel that failed, see recent failures, and retry or restore one.</p></div>
      <div className="ui-page-actions"><button className="button secondary" onClick={() => setMode('runs')}>Back to Session history</button></div></header>
    <Suspense fallback={<p className="control-note">Opening failed runs…</p>}><Recovery /></Suspense></section>;
  return <section className="ui-page wide history-panel">
    <header className="ui-page-head"><span className="ui-page-icon" aria-hidden="true"><History /></span><div><h1>Session history</h1><p>Saved output of your runs, past and running, to read or restore to a channel.</p></div>
      <div className="ui-page-actions"><button className="button secondary" title="The conversations Claude Code, Codex, Gemini and Hermes saved themselves (their native history)" onClick={() => setMode('native')}>Saved conversations</button><button className="button secondary" onClick={() => setMode('failed')}>Failed runs</button><button className="button secondary" aria-label="Refresh history" onClick={() => void refresh()} disabled={loading}><RefreshCw className={loading ? 'spin' : ''} />Refresh</button></div></header>
    {error && <p className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
    {!runs.length ? <div className="ui-card ui-empty history-none"><FileText aria-hidden="true" /><h2>{loading ? 'Loading history…' : error ? 'No history to show' : 'No recorded runs yet'}</h2><p>{error ? 'Refresh history to try again.' : 'Start a Claude Code or Codex channel; its terminal output is saved on this computer.'}</p></div> : <div className="history-workbench">
      <div className="ui-card history-runs"><div className="ui-card-head"><Rows3 aria-hidden="true" /><h2>Recorded runs</h2><span className="ui-count neutral">{runs.length}</span></div>
        <label className="help-search history-filter"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Filter recorded runs" placeholder="Filter runs" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {!shown.length && <div className="ui-empty"><SearchX aria-hidden="true" /><h3>No runs match</h3><p>None of the {runs.length} runs has “{query.trim()}” in its channel, folder, engine or date.</p><button className="button secondary" onClick={() => setQuery('')}>Clear filter</button></div>}
        <ul className="ui-list history-list" aria-label="Recorded CLI runs">{shown.map((item) => { const named = runTitle(item, sessions); return <li key={item.runId}><button className={`ui-row history-run ${item.runId === selected ? 'selected' : ''}`} aria-current={item.runId === selected ? 'true' : undefined} onClick={() => { setSelected(item.runId); setConfirmRestore(false); }} aria-pressed={item.runId === selected}>
          <span className={`ui-avatar ${item.engine}`} aria-hidden="true">{createElement(ENGINE_ICONS[item.engine])}</span>
          <span className="ui-row-main"><span className="history-run-title"><strong>{named.title}</strong><span className={`ui-badge ${runBadge(item).tone}`}>{runBadge(item).word}</span></span>{!named.title.endsWith(named.folder) && <span className="history-run-folder">{named.folder}</span>}<small>{DEFAULT_TITLES[item.engine]} · {item.config.model || DEFAULT_MODEL}</small><span className="history-path" title={item.cwd}>{pathTail(item.cwd, 32)}</span><small>{date(item.startedAt)} · {bytes(item.recordedBytes)}</small></span>
        </button></li>; })}</ul></div>
      <article className="ui-card history-record">
        <div className="ui-card-head"><span className={`ui-avatar small ${run?.engine ?? 'neutral'}`} aria-hidden="true">{createElement(run ? ENGINE_ICONS[run.engine] : TerminalSquare)}</span><h2>{run ? runTitle(run, sessions).title : 'Recorded run'} <span className="history-model">{run ? `${DEFAULT_TITLES[run.engine]} · ${run.config.model || DEFAULT_MODEL}` : ''}</span></h2>{run && <span className={`ui-badge ${runBadge(run).tone}`}>{runBadge(run).word}</span>}</div>
        <code className="history-cwd">{run?.cwd}</code>
        <div className="history-metadata"><span>Started {run && date(run.startedAt)}</span><span>{run?.endedAt ? `Ended ${date(run.endedAt)}` : 'Run is active · Refresh to update'}</span>{run && run.status !== 'running' && <button className="button secondary small" onClick={() => setConfirmRestore(true)}>Restore launch settings to a channel</button>}</div>
        {run?.status === 'interrupted' && <div className="ui-banner warning"><TriangleAlert aria-hidden="true" /><span>This process was interrupted. Its recorded output is history; no CLI process was recovered.</span></div>}
        {run && run.status !== 'running' && confirmRestore && <div className="ui-banner warning history-restore"><TriangleAlert aria-hidden="true" /><div><p>This adds an idle channel with this run’s agent, settings and folder; with all channels in use, it replaces the first idle one. Nothing starts until you press Start, and the agent picks up its conversation when it can.</p><div className="ui-actions"><button className="button primary small" onClick={() => { if (!showAdded(() => { makeRoom(); useWorkspaceStore.getState().restoreRun(run); })) setError('Every channel is running or starting. Stop a channel before restoring.'); }}>Confirm restore</button><button className="button secondary small" onClick={() => setConfirmRestore(false)}>Cancel</button></div></div></div>}
        {(log?.tailOnly || log?.logTruncated) && <div className="ui-banner info"><Info aria-hidden="true" /><span>{log.tailOnly && 'Showing the final 1 MiB of saved output. '}{log.logTruncated && 'Part of this run’s output was not saved because it reached the per-run limit.'}</span></div>}
        {logError ? <p className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{logError}</span></p> : <pre aria-label="Saved terminal output" tabIndex={0}>{log ? visibleOutput(log.text) || 'This run produced no saved output.' : 'Loading saved output…'}</pre>}
      </article></div>}
  </section>;
}
