import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CloudOff, ExternalLink, GitBranch, Laptop, LoaderCircle, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { CLOUD_LEVEL_LABEL, CLOUD_SITE, mayGoOn, type CloudItem, type CloudSession } from '../../../shared/cloud-sessions';
import { applyCloud, changeCloud, checkCloud, continueHere, earlierCloud, openCloudSite, seenCloud, sendCloud, watchCloud } from '../../runtime/cloud-sessions';
import { useNewChannel } from '../../runtime/new-channel';
import { useRoom } from '../../runtime/finish-channel';
import { cloudAgent, cloudHome, cloudStale, useCloudStore } from '../../state/cloud-store';
import { folderName, useWorktrees } from '../../state/projects';
import { showNew } from '../../state/sidebar';
import { createSession } from '../../state/workspace-store';
import { followsBottom, ToolCard } from '../chat/ChatParts';
import { Markdown } from '../chat/Markdown';
import { ModelMenu } from '../chat/ModelMenu';

const HERE = navigator.userAgent.includes('Mac') ? 'this Mac' : navigator.userAgent.includes('Windows') ? 'this PC' : 'this computer';
/** "4:52 PM", with its day when that is not today. */
const readAt = (at: string) => { const when = new Date(at); return when.toLocaleString('en-US', { ...(when.toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' }); };
/** A tool's input as Claude Code gave it: an object, unless it was too long to keep whole. */
export function toolInput(input: string): Record<string, unknown> { try { const value = JSON.parse(input) as unknown; if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>; } catch { /* Cut short, or plain words. */ } return input ? { input } : {}; }

function Entry({ item, working }: { item: CloudItem; working: boolean }) {
  if (item.kind === 'user') return <div className="chat-message user"><span className="tr-sr-only">You said:</span><p className="chat-user-text">{item.text}</p></div>;
  if (item.kind === 'assistant') return <div className="chat-message assistant"><span className="tr-sr-only">Claude Code said:</span><Markdown text={item.text} /></div>;
  if (item.kind === 'tool') return <div className="chat-message assistant"><ToolCard block={{ type: 'tool', id: '', name: item.name, input: toolInput(item.input) }} result={item.output !== undefined ? { text: item.output, isError: item.failed === true, image: false } : working && !item.ended ? undefined : { text: '', isError: false, image: false, ended: true }} /></div>;
  return <p className={`chat-notice ${item.failed ? 'error' : ''}`}>{item.text}</p>;
}
const together = (item?: CloudItem) => item?.kind === 'tool' && item.together === true;
/** How much a diff changes, in words. */
export function diffSize(diff: string): string {
  const lines = diff.split('\n'); const files = lines.filter((line) => line.startsWith('diff --git ')).length; const count = (sign: string) => lines.filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length;
  const added = count('+'); return `${files} ${files === 1 ? 'file' : 'files'}, ${added} ${added === 1 ? 'line' : 'lines'} added, ${count('-')} removed`;
}
function Changes({ session, project }: { session: CloudSession; project: string }) {
  const { id, diff = '' } = session; const applying = useCloudStore((state) => state.busy[id] === 'applying'); const note = useCloudStore((state) => state.notes[id]);
  if (!diff.trim()) return session.state === 'done' ? <p className="chat-notice">{session.checkedAt ? 'It finished without changes to show. What it wrote is on chatgpt.com.' : ''}</p> : null;
  return <><details className="chat-tool cloud-changes" open><summary><GitBranch size={13} aria-hidden="true" /><strong>Changes</strong><span className="chat-tool-summary">{diffSize(diff)}{session.diffCut ? ', the first part of them shown' : ''}</span></summary>
    <pre>{diff.split('\n').map((line, index) => <span key={index} className={/^\+(?!\+\+)/.test(line) ? 'added' : /^-(?!--)/.test(line) ? 'removed' : undefined}>{line}{'\n'}</span>)}</pre></details>
    <div className="chat-permission-actions"><button type="button" className="button primary" disabled={applying} onClick={() => void applyCloud(id)}>{applying ? 'Applying…' : `Apply to ${project} on ${HERE}`}</button></div>
    {note && <p className="chat-notice" role="status">{note}</p>}</>;
}

/**
 * One session in the cloud (docs/cloud-sessions.md): what was said as far as Trace has read it, and for Claude Code a
 * box to go on in. It is not quite live: while it works and this is shown, it is read again 15 seconds after each read
 * (`watchCloud`), and on Check now.
 */
export function CloudView({ id }: { id: string }) {
  const session = useCloudStore((state) => state.sessions.find((item) => item.id === id)); const loaded = useCloudStore((state) => state.loaded);
  const busy = useCloudStore((state) => state.busy[id]); const error = useCloudStore((state) => state.errors[id]) ?? ''; const said = useCloudStore((state) => state.said[id]); const draft = useCloudStore((state) => state.drafts[id]) ?? '';
  const step = useNewChannel((state) => state.step); const worktrees = useWorktrees((state) => state.list); const room = useRoom();
  const thread = useRef<HTMLDivElement>(null); const box = useRef<HTMLTextAreaElement>(null); const keep = useRef<number | null>(null); const pinned = useRef(true); const lastTop = useRef(0); const [told, setTold] = useState('');
  useEffect(() => { const now = useCloudStore.getState().sessions.find((item) => item.id === id); if (now && cloudStale(now)) void checkCloud(id, true); }, [id, loaded]);
  useEffect(() => loaded ? watchCloud(id) : undefined, [id, loaded]);
  useEffect(() => { if (session?.unread) seenCloud(id); }, [id, session?.unread]);
  const count = (session?.items.length ?? 0) + (said?.length ?? 0);
  // Earlier words, put in above, leave what is being read where it is. New ones at the end are shown to who is at the end:
  // by what was read and not by its count, which stays the same once the oldest give way (400 entries).
  useLayoutEffect(() => { const list = thread.current; if (!list || keep.current === null) return; list.scrollTop = list.scrollHeight - keep.current; keep.current = null; pinned.current = false; }, [count]);
  useLayoutEffect(() => { const list = thread.current; if (list && pinned.current && keep.current === null) list.scrollTop = list.scrollHeight; }, [session, said]);
  useLayoutEffect(() => { const field = box.current; if (!field) return; field.style.height = 'auto'; field.style.height = `${Math.min(field.scrollHeight + 2, 200)}px`; }, [draft]);
  const config = useMemo(() => { const base = createSession('claude').config; return base.engine === 'claude' ? { ...base, model: session?.model ?? '', ...(session?.effort ? { effort: session.effort } : {}), ...(session?.profileId ? { accountProfileId: session.profileId } : {}) } : null; }, [session?.model, session?.effort, session?.profileId]);
  if (!session) return loaded ? <div className="chat-view"><div className="chat-thread"><div className="chat-empty"><CloudOff aria-hidden="true" /><strong>That session is no longer listed</strong><button type="button" className="button" onClick={() => showNew()}>New channel</button></div></div></div> : null;
  const { engine, state } = session; const claude = engine === 'claude'; const site = CLOUD_SITE[engine]; const home = cloudHome(session.directory, worktrees); const project = folderName(home); const working = state === 'working';
  const canSend = Boolean(draft.trim()) && (!busy || busy === 'reading' || busy === 'earlier'); const send = () => { if (!canSend) return; pinned.current = true; void sendCloud(id, draft); };
  const check = () => { setTold('Reading it now…'); void checkCloud(id).then((read) => setTold(read ? `Read at ${readAt(new Date().toISOString())}.` : '')); };
  const onKey = (event: KeyboardEvent) => { if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return; event.preventDefault(); send(); };
  return <section className="cloud-view" aria-labelledby="cloud-title">
    <header className="cloud-bar"><div><h1 id="cloud-title">{session.title}</h1><p>{cloudAgent[engine]} in the cloud, on {project}{session.environment ? `, environment ${session.environment}` : ''}. {busy === 'reading' ? 'Reading it now…' : session.checkedAt ? `Read at ${readAt(session.checkedAt)}.` : 'Not read yet.'}</p>{/* Only a read the person asked for is told to a screen reader, not one every 15 seconds. */}<span className="tr-sr-only" role="status">{told}</span></div>
      <div className="cloud-acts">
        <button type="button" className="quiet-button" disabled={Boolean(busy)} title={claude ? 'Read what is new. Uses a little of your Claude plan' : 'Ask Codex how the task is going'} onClick={check}><RefreshCw size={16} className={busy === 'reading' ? 'spin' : undefined} aria-hidden="true" />Check now</button>
        <button type="button" className="quiet-button" title={claude ? 'Its own page, where you answer anything it asks permission for' : 'The task’s own page, where you can go on with it'} onClick={() => void openCloudSite(id)}><ExternalLink size={16} aria-hidden="true" />Open on {site}</button>
        {claude && <button type="button" className="quiet-button" disabled={Boolean(step) || !room} title={room ? `A new chat on ${HERE}, in its own copy of the project, that knows the conversation so far. The one in the cloud stays as it is` : 'All places are taken. Close or finish a channel first'} onClick={() => void continueHere(session)}><Laptop size={16} aria-hidden="true" />Continue on {HERE}</button>}</div></header>
    <div className="chat-view">
      <div className="chat-thread" ref={thread} role="log" aria-label={`${session.title}, in the cloud`} tabIndex={0} onScroll={(event) => { pinned.current = followsBottom(event.currentTarget, lastTop, pinned.current); }}>
        {session.earlier && <button type="button" className="quiet-button small chat-earlier" disabled={Boolean(busy)} onClick={() => { const list = thread.current; keep.current = list ? list.scrollHeight - list.scrollTop : null; void earlierCloud(id).then(() => { setTimeout(() => { keep.current = null; }); }); }}>{busy === 'earlier' ? 'Reading…' : 'Show earlier messages'}</button>}
        {session.items.map((item, index, all) => <Fragment key={index}><Entry item={item} working={working} />{together(item) && !together(all[index + 1]) && <p className="chat-notice">These steps ran side by side. Claude Code does not say which result is whose, so some may be swapped.</p>}</Fragment>)}
        {said?.map((text, index) => <Entry key={`said-${index}`} item={{ kind: 'user', text, at: null }} working={working} />)}
        {!session.items.length && !said?.length && !session.checkedAt && busy === 'reading' && <div className="chat-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><strong>Reading the session…</strong></div>}
        {!claude && <Changes session={session} project={project} />}
        {working && <p className="chat-working">{session.checkedAt ? 'Still working when Trace last read it.' : 'It has begun.'} While this is open, Trace reads it again about every 15 seconds, until two reads in a row fail. Check now reads it at once.</p>}
        {mayGoOn(session) !== null && <p className="chat-notice">Claude started something in the background, and may go on by itself when that is done. While this is open, Trace looks again now and then, for up to an hour.</p>}
        {state === 'failed' && <p className="chat-notice error">{claude ? 'Its last turn stopped before it was done. Write to it to go on.' : 'Codex says the task failed. Its page on chatgpt.com says why.'}</p>}
      </div>
      <div className="chat-composer">
        {step && <p className="tr-new-step" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{step}</p>}
        {error && <p className="chat-notice error" role="alert">{error}</p>}
        {claude && config ? <div className="chat-input-row">
          <ModelMenu sessionId={id} config={config} directory={home} live={{ model: null }} running={false} busy={false} disabled={busy === 'changing' || busy === 'sending'} onError={() => {}} own={{ asked: session.asked ? { ...(session.asked.model ? { model: session.asked.model } : {}), ...(session.asked.effort ? { effort: session.asked.effort } : {}) } : null, choose: (change) => void changeCloud(id, change), when: 'A change is sent to the session, which says when it has taken it.' }} />
          <button type="button" className="chat-model cloud-level" title={`${session.level ? `It was started with ${CLOUD_LEVEL_LABEL[session.level]}. ` : ''}Claude changes what a session in the cloud may do only on claude.ai. Click to open it there`} aria-label={`${session.level ? `Access: ${CLOUD_LEVEL_LABEL[session.level]}` : 'Access'}. Change it on claude.ai`} onClick={() => void openCloudSite(id)}><ShieldCheck size={14} aria-hidden="true" /><span className="chat-model-words"><span>{session.level ? CLOUD_LEVEL_LABEL[session.level] : 'Access'}</span></span><ExternalLink size={14} aria-hidden="true" /></button>
          <div className="chat-input-box"><textarea ref={box} rows={1} aria-label="Message to the session in the cloud" placeholder="Message the session in the cloud" value={draft} readOnly={busy === 'sending'} onChange={(event) => useCloudStore.setState((now) => ({ drafts: { ...now.drafts, [id]: event.target.value } }))} onKeyDown={onKey} /></div>
          <button type="button" className="chat-icon send" aria-label="Send" title="Send" disabled={!canSend} onClick={send}>{busy === 'sending' ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}</button></div>
          : <p className="cloud-closed">Codex takes no more messages for a cloud task from here. Start a new one, or go on with it on chatgpt.com.</p>}
      </div>
    </div>
  </section>;
}
