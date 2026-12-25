import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { askLength, askWords, CONNECTOR_ARM_MS, type ConnectorAsk } from '../../../shared/connector';
import { askConnector, useConnector } from '../../state/connector-store';

/**
 * What an assistant in the cloud wants to do (the Trace connector), over whatever page is open: all of what it wrote,
 * how much the agent may do, and the two answers. Nothing here takes the focus, so a key meant for a terminal never
 * answers it, and its buttons wait a moment once it is drawn or has moved, so a click meant for something else does not
 * either. One is shown at a time. The card goes when it is answered, here or on a phone, or when its 10 minutes are over.
 */
export function AssistantAsks() {
  const asks = useConnector((state) => state.status?.asks); const [problem, setProblem] = useState<{ title: string; message: string } | null>(null);
  // What the person allowed and Trace could not do: said after its own card is gone, as a request is over once answered.
  const decide = (ask: ConnectorAsk) => (allow: boolean) => askConnector({ action: 'connector-decide', id: ask.id, allow }).catch((e: Error) => { setProblem({ title: askWords(ask).title, message: e.message }); void askConnector().catch(() => {}); });
  return <>{problem && <article className="tr-toast failed assistant-ask" aria-label={`Not done: ${problem.title}`}><header><strong>Not done: {problem.title}</strong><button type="button" className="tr-toast-close icon-button small" aria-label="Dismiss this notice" onClick={() => setProblem(null)}><X /></button></header><p role="alert">{problem.message}</p></article>}
    {asks?.[0] && <AskCard key={asks[0].id} ask={asks[0]} more={asks.length - 1} decide={decide(asks[0])} />}</>;
}
export function AskCard({ ask, more = 0, decide }: { ask: ConnectorAsk; more?: number; decide: (allow: boolean) => Promise<unknown> }) {
  const { title, yes, no } = askWords(ask); const [busy, setBusy] = useState(false); const [now, setNow] = useState(Date.now()); const [armed, setArmed] = useState(false); const card = useRef<HTMLElement>(null); const stood = useRef({ place: '', since: 0 });
  useEffect(() => { const tick = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(tick); }, []);
  // Where it stands, looked at often: other notices come and go under and over it, and the Needs you list hides it for a while.
  const still = () => { const box = card.current?.checkVisibility({ visibilityProperty: true }) ? card.current.getBoundingClientRect() : undefined; const place = box ? `${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.bottom)}` : ''; if (place !== stood.current.place) stood.current = { place, since: Date.now() }; return place !== '' && Date.now() - stood.current.since >= CONNECTOR_ARM_MS; };
  useEffect(() => { const look = setInterval(() => setArmed(still()), 100); return () => clearInterval(look); }, []);
  const answer = (allow: boolean) => { if (!still()) { setArmed(false); return; } setBusy(true); void decide(allow).finally(() => setBusy(false)); };
  const left = Math.max(1, Math.ceil((Date.parse(ask.expiresAt) - now) / 60_000));
  return <article ref={card} className="tr-toast waiting assistant-ask" aria-label={title}>
    <header><strong title={title}>{title}</strong></header>
    <AskFacts ask={ask} />
    {ask.text && <p className="ui-hint">{askLength(ask.text)}</p>}
    {ask.text && <div className="assistant-ask-text" tabIndex={0} role="group" aria-label="What it wrote">{ask.text}</div>}
    <p className="ui-hint">It waits {left} more {left === 1 ? 'minute' : 'minutes'}.{more > 0 && ` ${more} more ${more === 1 ? 'request' : 'requests'} after this one.`}</p>
    <footer><button type="button" className="tr-toast-action button small secondary" disabled={busy || !armed} onClick={() => answer(false)}>{no}</button><button type="button" className="tr-toast-action button small primary" disabled={busy || !armed} onClick={() => answer(true)}>{yes}</button></footer>
  </article>;
}
function AskFacts({ ask }: { ask: ConnectorAsk }) {
  return <p className="assistant-ask-facts">{[ask.agent, ask.account && `${ask.account} account`, ask.project, ask.state].filter(Boolean).join(' · ')}{ask.level && <>{' · '}<span className={ask.full ? 'assistant-ask-full' : undefined}>{ask.full ? 'Full access: it acts without asking you' : ask.level}</span></>}</p>;
}
