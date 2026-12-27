import { useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { Session } from '../../../shared/types';
import { remoteControl } from '../../runtime/use-native-host';
import { channelNameNow } from '../../state/channel-names';
import { channelState } from '../../state/channel-state';
import { useChatStore } from '../../state/chat-store';
import { channelsOf, useWorkspaceStore } from '../../state/workspace-store';

/** The runs whose notice was dismissed: it is not shown for them again when Trace next opens and takes them up. */
const KEY = 'coding-hub-updated-agents';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
export function dismissedRuns(store: Store = localStorage): string[] { try { const value: unknown = JSON.parse(store.getItem(KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; } }
export function dismissRuns(runs: string[], store: Store = localStorage): string[] { const next = [...new Set([...dismissedRuns(store), ...runs])].slice(-50); try { store.setItem(KEY, JSON.stringify(next)); } catch { /* It lasts for this window. */ } return next; }

/** Two names at most, then how many more. */
export const namesOf = (names: string[]) => names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ').replace(/, ([^,]*)$/, names.length > 1 ? ' and $1' : ', $1');
/** What it says: `names`, all of them; `working`, those among them in the middle of something, which are left alone. */
export function updatedWords(names: string[], working: string[], missing: string[]) {
  const one = names.length === 1;
  return `${namesOf(names)} started before Trace was updated and ${one ? 'does' : 'do'} not have what the update brought: ${missing.join(', ')}.${working.length ? ` ${one ? 'It is' : namesOf(working) + (working.length === 1 ? ' is' : ' are')} busy now, and can be restarted after.` : ''}`;
}

export function UpdatedAgentsCard({ names, working, missing, restarting, error, onRestart, onDismiss }: { names: string[]; working: string[]; missing: string[]; restarting: boolean; error: string | null; onRestart(): void; onDismiss(): void }) {
  const [asking, setAsking] = useState(false); const ready = names.length - working.length; const button = ready === 1 ? names.length === 1 ? 'Restart it' : 'Restart 1 channel' : `Restart ${ready} channels`;
  return <article className="tr-toast updated-agents" aria-label="Restart to get what is new">
    <header><strong>Restart to get what’s new</strong><button type="button" className="tr-toast-close icon-button small" aria-label="Dismiss the notice about channels from before the update" onClick={onDismiss}><X /></button></header>
    <p>{updatedWords(names, working, missing)}</p>
    {error && <p role="alert">{error}</p>}
    {asking && ready > 0 && <p>{ready === 1 ? 'It stops and starts' : 'Each stops and starts'} again on {ready === 1 ? 'its' : 'its own'} conversation. Anything {ready === 1 ? 'it' : 'they'} left running in the background stops.</p>}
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
