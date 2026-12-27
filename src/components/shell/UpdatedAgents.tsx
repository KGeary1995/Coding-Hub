import { useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { Session } from '../../../shared/types';
import { dismissedRuns, dismissRuns, restartLabel, restartWarning, updatedWords } from '../../runtime/updated-agents';
import { remoteControl } from '../../runtime/use-native-host';
import { channelNameNow } from '../../state/channel-names';
import { channelState } from '../../state/channel-state';
import { useChatStore } from '../../state/chat-store';
import { channelsOf, useWorkspaceStore } from '../../state/workspace-store';

export function UpdatedAgentsCard({ names, working, missing, restarting, error, onRestart, onDismiss }: { names: string[]; working: string[]; missing: string[]; restarting: boolean; error: string | null; onRestart(): void; onDismiss(): void }) {
  const [asking, setAsking] = useState(false); const ready = names.length - working.length; const button = restartLabel(ready, names.length);
  return <article className="tr-toast updated-agents" aria-label="Restart to get what is new">
    <header><strong>Restart to get what’s new</strong><button type="button" className="tr-toast-close icon-button small" aria-label="Dismiss the notice about channels from before the update" onClick={onDismiss}><X /></button></header>
    <p>{updatedWords(names, working, missing)}</p>
    {error && <p role="alert">{error}</p>}
    {asking && ready > 0 && <p>{restartWarning(ready)}</p>}
    <footer>{asking && ready > 0
      ? <><button type="button" className="tr-toast-action button small secondary" autoFocus onClick={() => setAsking(false)}>Not now</button><button type="button" className="tr-toast-action button small primary" onClick={() => { setAsking(false); onRestart(); }}>{button}</button></>
      : <button type="button" className="tr-toast-action button small primary" disabled={restarting || !ready} onClick={() => setAsking(true)}><RotateCcw aria-hidden="true" />{restarting ? 'Restarting…' : ready ? button : 'Busy now'}</button>}</footer>
  </article>;
}

const busy = (session: Session) => ['working', 'waiting', 'starting'].includes(channelState(session));
/**
 * Channels the background runner kept running through an update of Trace, whose agents were started before it and so lack
 * something it brought (Session.missing, shared/new-at-start.ts). Restarted only when the person says so, and never one
 * that is working or waiting for them. Dismissed, it stays away for those runs.
 */
export function UpdatedAgents() {
  const sessions = useWorkspaceStore((state) => state.sessions); useChatStore((state) => state.threads);
  const [dismissed, setDismissed] = useState(() => dismissedRuns()); const [restarting, setRestarting] = useState(false); const [error, setError] = useState<string | null>(null);
  const old = channelsOf(sessions).filter((session) => session.status === 'running' && session.missing?.length && session.runId && !dismissed.includes(session.runId));
  if (!old.length) return null;
  const restart = async () => {
    setRestarting(true); setError(null);
    // One at a time, as Settings → Tools does; each asked again as its turn comes, since the person may have written to it meanwhile.
    try { const failed: string[] = []; for (const { id, runId } of old) { const now = useWorkspaceStore.getState().sessions.find((session) => session.id === id); if (!now || now.runId !== runId || busy(now)) continue; const why = await remoteControl(id, 'restart'); if (why) failed.push(why); } if (failed.length) setError([...new Set(failed)].join(' ')); }
    finally { setRestarting(false); }
  };
  return <UpdatedAgentsCard names={old.map(channelNameNow)} working={old.filter(busy).map(channelNameNow)} missing={[...new Set(old.flatMap((session) => session.missing!))]} restarting={restarting} error={error} onRestart={() => void restart()} onDismiss={() => setDismissed(dismissRuns(old.map((session) => session.runId!)))} />;
}
