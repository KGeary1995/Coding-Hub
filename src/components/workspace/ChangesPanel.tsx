import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { statusLabel } from '../../../shared/change-groups';
import type { GitChange, GitStatus, Session } from '../../../shared/types';
import { channelDirectory } from '../../state/channel-names';
import { useSidebar } from '../../state/sidebar';
import { useWorkspaceStore } from '../../state/workspace-store';

/** How often the list is read again while it shows. */
const EVERY_MS = 5000;
/** What a file's line says of it: what is on disk now, else what is staged. */
export const changeWord = (change: GitChange) => change.untracked ? 'New file' : statusLabel(change, change.worktreeStatus !== ' ' ? 'working' : 'staged');

/** What has changed in a large channel's folder, beside its conversation; the diffs and the commit are on Changes. */
export function ChangesPanel({ session }: { session: Session }) {
  const rootDirectory = useWorkspaceStore((state) => state.rootDirectory); const directory = channelDirectory(session, rootDirectory);
  const [status, setStatus] = useState<GitStatus | null>(null); const [error, setError] = useState('');
  useEffect(() => {
    const host = window.codingHub; setStatus(null); setError(''); if (!host || !directory) { setError('Changes need the desktop app and a project folder.'); return; }
    let live = true; let timer: ReturnType<typeof setTimeout> | undefined; let opened: string | null = null;
    const read = async () => {
      if (!document.hidden) { const result = await host.gitStatus({ repositoryId: opened! }).catch(() => null); if (!live) return; if (result?.ok) { setStatus(result.value); setError(''); } else setError(result?.error.message ?? 'The changes could not be read.'); }
      if (live) timer = setTimeout(() => void read(), EVERY_MS);
    };
    void host.openRepository({ directory }).then((result) => {
      if (!result.ok) { if (live) setError(result.error.message); return; }
      if (!live) { void host.closeRepository({ repositoryId: result.value.id }).catch(() => {}); return; }
      opened = result.value.id; void read();
    }).catch(() => { if (live) setError('The folder could not be opened.'); });
    return () => { live = false; clearTimeout(timer); if (opened) void host.closeRepository({ repositoryId: opened }).catch(() => {}); };
  }, [directory]);
  const review = () => { useWorkspaceStore.setState({ reviewSessionId: session.id }); useWorkspaceStore.getState().setView('diff'); };
  const count = status?.changes.length ?? 0;
  return <aside className="tr-changes-side" aria-label="Changes">
    <header><h2>{status ? count ? `${count}${status.limited ? '+' : ''} changed ${count === 1 ? 'file' : 'files'}` : 'No changes' : 'Changes'}</h2><button type="button" className="icon-button" aria-label="Close changes" title="Close" onClick={() => useSidebar.setState({ changes: false })}><X size={16} /></button></header>
    {error ? <p className="tr-changes-note" role="status">{error}</p> : !status ? <p className="tr-changes-note" role="status">Reading the changes…</p> : !count ? <p className="tr-changes-note">Everything in this folder is committed.</p>
      : <ul>{status.changes.map((change) => <li key={change.path} title={change.path}><span>{change.path}</span><small>{changeWord(change)}</small></li>)}</ul>}
    {count > 0 && <button type="button" className="button" onClick={review}>Review and commit</button>}
  </aside>;
}
