import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { askWords, type ConnectorAsk } from '../../../shared/connector';
import { askConnector, useConnector } from '../../state/connector-store';

/**
 * What an assistant in the cloud wants to do (the Trace connector), over whatever page is open: all of what it wrote,
 * how much the agent may do, and the two answers. Nothing here takes the focus, so a key meant for a terminal never
 * answers it. The card goes when it is answered, here or on a phone, or when its 10 minutes are over.
 */
export function AssistantAsks() {
  const asks = useConnector((state) => state.status?.asks); const [problem, setProblem] = useState<{ title: string; message: string } | null>(null);
  // What the person allowed and Trace could not do: said after its own card is gone, as a request is over once answered.
  const decide = (ask: ConnectorAsk) => (allow: boolean) => askConnector({ action: 'connector-decide', id: ask.id, allow }).catch((e: Error) => { setProblem({ title: askWords(ask).title, message: e.message }); void askConnector().catch(() => {}); });
  return <>{problem && <article className="tr-toast failed assistant-ask" aria-label={`Not done: ${problem.title}`}><header><strong>Not done: {problem.title}</strong><button type="button" className="tr-toast-close icon-button small" aria-label="Dismiss this notice" onClick={() => setProblem(null)}><X /></button></header><p role="alert">{problem.message}</p></article>}
    {asks?.map((ask) => <AskCard key={ask.id} ask={ask} decide={decide(ask)} />)}</>;
}
export function AskCard({ ask, decide }: { ask: ConnectorAsk; decide: (allow: boolean) => Promise<unknown> }) {
  const { title, yes, no } = askWords(ask); const [busy, setBusy] = useState(false); const [now, setNow] = useState(Date.now());
  useEffect(() => { const tick = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(tick); }, []);
  const answer = (allow: boolean) => { setBusy(true); void decide(allow).finally(() => setBusy(false)); };
  const left = Math.max(1, Math.ceil((Date.parse(ask.expiresAt) - now) / 60_000));
  return <article className="tr-toast waiting assistant-ask" aria-label={title}>
    <header><strong title={title}>{title}</strong></header>
    <AskFacts ask={ask} />
    {ask.text && <div className="assistant-ask-text" tabIndex={0} role="group" aria-label="What it wrote">{ask.text}</div>}
    <p className="ui-hint">It waits {left} more {left === 1 ? 'minute' : 'minutes'}.</p>
    <footer><button type="button" className="tr-toast-action button small secondary" disabled={busy} onClick={() => answer(false)}>{no}</button><button type="button" className="tr-toast-action button small primary" disabled={busy} onClick={() => answer(true)}>{yes}</button></footer>
  </article>;
}
function AskFacts({ ask }: { ask: ConnectorAsk }) {
  return <p className="assistant-ask-facts">{[ask.agent, ask.project, ask.state].filter(Boolean).join(' · ')}{ask.level && <>{' · '}<span className={ask.full ? 'assistant-ask-full' : undefined}>{ask.full ? 'Full access: it acts without asking you' : ask.level}</span></>}</p>;
}
