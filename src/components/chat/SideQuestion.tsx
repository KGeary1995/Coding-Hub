import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CornerDownLeft, MessageCircleQuestion, Send, Square, X } from 'lucide-react';
import { fromSideQuestion } from '../../../shared/chat';
import type { RemoteSide } from '../../../shared/remote';
import { chatDrafts, type ChatThread } from '../../state/chat-store';
import { latestAnswer } from '../../state/side-chats';
import { Item, refocus, requestLinks } from './ChatParts';

/** What the panel asks of the side chat: this window's own (SideChat), or a phone's on the computer (RemoteChat). Each answers why it could not, or null. */
export interface SideActions {
  ask: (question: string) => Promise<string | null>; stop: () => void; close: () => void;
  answer: (requestId: string, allow: boolean, answers?: Record<string, string>) => Promise<string | null>;
}
/**
 * A side question's panel over the message box (T3 Code's side chats), on the computer and the phone. `first`: a question
 * typed as `/btw …`, asked as soon as the copy runs. `touch`: a phone, where Enter is a new line, as in its message box.
 */
export function SideQuestion({ side, agent, thread, actions, onAdd, first, onFirst, touch = false }: { side: Omit<RemoteSide, 'agent'>; agent: string; thread: ChatThread; actions: SideActions; onAdd: (message: string) => void; first?: string; onFirst?: () => void; touch?: boolean }) {
  const [text, setText] = useState(() => chatDrafts.get(side.id)?.text ?? ''); const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null); const scroller = useRef<HTMLDivElement>(null);
  /** The question calls whose question card is in this thread: only those are left to the card (requestLinks). */
  const { carded } = requestLinks(thread.items);
  useEffect(() => { if (text) chatDrafts.set(side.id, { text, images: [] }); else chatDrafts.delete(side.id); }, [side.id, text]);
  useLayoutEffect(() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; }, [thread.items]);
  const running = side.status === 'running';
  // Once the box can be written in, not as the panel opens: it is off while the conversation is copied, and the Side
  // question button that was pressed is gone by then, so the focus was left on the page. Not taken from the message box (/btw).
  useEffect(() => { if (running) refocus(document, input.current); }, [running]);
  const latest = latestAnswer(thread);
  const send = (message: string) => { setError(''); void actions.ask(message).then((why) => { if (why) { setError(why); setText((current) => current || message); } }); };
  useEffect(() => { if (running && first) { onFirst?.(); send(first); } }, [running, first]);
  const ask = () => { const message = text.trim(); if (!message || !running || thread.busy) return; setText(''); send(message); };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key === 'Enter' && !touch && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); ask(); } if (event.key === 'Escape') { event.preventDefault(); actions.close(); } };
  const answer = (requestId: string) => async (allow: boolean, _allowEdits?: boolean, answers?: Record<string, string>) => { const why = await actions.answer(requestId, allow, answers); if (why) setError(why); };
  return <section className="side-chat" aria-label="Side question">
    <header className="side-chat-head">
      <MessageCircleQuestion size={14} aria-hidden="true" /><strong>Side question</strong>
      {/* A custom agent's copy (Hermes Agent's) has no read-only mode: what it still runs is said. */}
      <span>{agent} reads this conversation and the project{side.engine === 'custom' ? '. Trace declines every edit and command it asks about, but it still runs, without asking, the shell commands it does not find dangerous.' : ', and does not edit files.'} The chat does not see this unless you add it.</span>
      <button type="button" className="icon-button" aria-label="Close the side question" title="Close (Esc): stops this side chat" onClick={actions.close}><X size={14} /></button>
    </header>
    <div className="side-chat-thread chat-thread" ref={scroller} role="log" aria-label="Side question conversation" aria-live="polite">
      {!thread.items.length && <p className="chat-notice">{side.waiting ? `Waiting for ${agent} to finish its reply in the chat: it copies the conversation only between turns.` : side.status === 'starting' ? 'Copying the conversation…' : side.status === 'exited' ? 'This side chat has stopped.' : 'Ask about this conversation. Your question and its answer stay here.'}</p>}
      {thread.items.map((item) => <Item key={item.id} item={item} results={thread.results} agents={thread.agents} agent={agent} engine={side.engine} carded={carded.get(item.id)} answer={answer} view={() => {}} />)}
      {thread.busy && <p className="chat-working"><span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>{agent} is answering</p>}
      {(error || side.error) && <p className="chat-notice error" role="alert">{error || side.error}</p>}
    </div>
    {latest && <div className="side-chat-add"><button type="button" className="button secondary small" title="Send this answer to the chat as your message, with the question it answers" onClick={() => onAdd(fromSideQuestion(latest.question, latest.answer))}><CornerDownLeft size={13} aria-hidden="true" />Add to chat</button></div>}
    <div className="chat-input-row">
      <textarea ref={input} rows={1} value={text} disabled={!running} placeholder={running ? touch ? 'Ask a side question' : 'Ask a side question (Enter to send, Esc to close)' : side.status === 'starting' ? 'Starting…' : 'Close and ask again'} aria-label="Side question" onChange={(event) => setText(event.target.value)} onKeyDown={onKey} />
      {thread.busy ? <button type="button" className="chat-icon stop" aria-label="Stop the side answer" onClick={actions.stop}><Square size={14} /></button>
        : <button type="button" className="chat-icon send" aria-label="Ask" disabled={!running || !text.trim()} onClick={ask}><Send size={16} /></button>}
    </div>
  </section>;
}
