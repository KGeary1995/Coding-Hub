import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, Bot, CircleAlert, LoaderCircle, MessagesSquare, Play, RotateCcw, Send, Sparkles, Square, Users } from 'lucide-react';
import type { LinkedBot, LinkedBotChatOpen, LinkedBotSkills as LinkedSkills, LinkedBotTeams, LinkedComputer, ChatReplay, RemoteBotAction, RemoteBotManaged, RemoteRoom, RemoteRoomMessage, RemoteRoomRequest, RemoteSkill, RemoteSkillManage } from '../../../shared/remote';
import { MAX_BOT_SKILLS, skillProblem, SKILL_NAME_MAX, SKILL_TEXT_MAX, SKILL_USE_MAX } from '../../../shared/bots';
import type { ChatImage, ChatRequest } from '../../../shared/chat';
import { botAct, botPausedNote, botStateWords } from '../../../phone/screens';
import { skillManage } from '../../../phone/bot-manage';
import { linkedChatKey, receiveReplay, RemoteChat, showSaved } from '../chat/RemoteChat';
import { ROOM_STATE_WORD, stopWords, tooLong, workTitle } from '../../../shared/bot-room';
import { workbench } from '../../runtime/workbench';
import { timeOf } from '../bots/TeamRoom';
import { ago } from '../workspace/EmptyWorkspace';

/** The line under a team's name: "3 bots, 2 things wait for you · paused" (the phone's words, shared/bot-teams.ts has the bots' own). */
export function linkedTeamLine(team: LinkedBotTeams['teams'][number]) {
  const needs = team.bots.reduce((sum, bot) => sum + (bot.needs ?? 0), 0);
  return [`${team.bots.length || 'No'} ${team.bots.length === 1 ? 'bot' : 'bots'}`, needs ? `${needs} ${needs === 1 ? 'thing waits' : 'things wait'} for the person` : '', team.paused ? 'paused' : '', team.lead ? `led by ${team.bots.find((bot) => bot.id === team.lead)?.name ?? 'a bot'}` : ''].filter(Boolean).join(' · ');
}
/** The room's messages as drawn: each work card with the request it answers (workTitle), and whether it can still be stopped. */
export function RoomLog({ room, onStop, busy }: { room: RemoteRoom; onStop: (message: Extract<RemoteRoomMessage, { kind: 'work' }>) => void; busy: boolean }) {
  if (!room.messages.length) return <p className="muted">Nothing has been asked of this team yet.</p>;
  return <ol className="linked-room-log">{room.messages.map((message) => {
    if (message.kind === 'person') return <li key={message.id} className="linked-room-person"><span className="meta">The person · {timeOf(message.at)}</span><p>{message.text}</p></li>;
    if (message.kind === 'handoff') return <li key={message.id} className="linked-room-line"><span>{message.fromName} handed this to {message.toName}</span>{message.note && <small>{message.note}</small>}</li>;
    if (message.kind === 'note') return <li key={message.id} className="linked-room-line"><span>{message.text}</span></li>;
    const request = room.messages.find((item): item is Extract<RemoteRoomMessage, { kind: 'person' }> => item.kind === 'person' && item.id === message.request); const live = message.state === 'waiting' || message.state === 'working';
    return <li key={message.id} className={`linked-room-work ${message.state}`}><div className="linked-room-work-head"><strong>{message.name}</strong><span className="muted">{workTitle(message, request)}</span><span className="ui-badge">{ROOM_STATE_WORD[message.state]}</span>
      {live && <button className="tr-detail-button stop" disabled={busy} aria-label={`Stop ${message.name}’s work on this request`} onClick={() => onStop(message)}><Square size={12} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Stop</span></button>}</div>
      {message.text && <p className={`linked-room-result ${message.state === 'failed' ? 'failed' : ''}`}>{message.text}</p>}</li>;
  })}</ol>;
}
/**
 * A team's Team room on another computer (docs/bots.md, section 23.9, 24.5): its log and each bot's work card, a box to
 * write to the team, and Stop on a card. The computer there keeps the room and decides what may be sent (its own words
 * come back when it refuses); this reads it as the tab opens, after each message or Stop, and every few seconds while a
 * bot is working and the window is shown. A Trace there that is older says it needs updating.
 */
export function LinkedTeamRoom({ computer, team, onBack }: { computer: LinkedComputer; team: LinkedBotTeams['teams'][number]; onBack: () => void }) {
  const [room, setRoom] = useState<RemoteRoom | null>(null); const [error, setError] = useState(''); const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [note, setNote] = useState('');
  const asked = useRef(0);
  const ask = async (request: RemoteRoomRequest) => { const mine = ++asked.current; const answer = await workbench<RemoteRoom>({ action: 'linked-bot-room', id: computer.id, request }); if (mine === asked.current) { setRoom(answer); setError(''); } return answer; };
  const read = () => { void ask({ action: 'read', team: team.key }).catch((reason: Error) => setError(reason.message)); };
  useEffect(() => { setRoom(null); setError(''); read(); }, [computer.id, team.key]);
  const working = Boolean(room?.working.length);
  useEffect(() => { if (!working) return; const timer = setInterval(() => { if (!document.hidden) read(); }, 5000); return () => clearInterval(timer); }, [working, computer.id, team.key]);
  async function act(run: () => Promise<void>) { setBusy(true); setNote(''); setError(''); try { await run(); } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); } }
  const send = () => { const message = text.trim(); const long = tooLong(message); if (long) { setError(long); return; } if (!message) return; void act(async () => { await ask({ action: 'send', team: team.key, text: message }); setText(''); }); };
  const stop = (work: Extract<RemoteRoomMessage, { kind: 'work' }>) => void act(async () => { const answer = await ask({ action: 'stop', team: team.key, botId: work.botId, work: work.id }); if (answer.stopped) setNote(stopWords(work.name, answer.stopped)); });
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) send(); } };
  return <section className="linked-room" aria-label={`${team.name} team room on ${computer.name}`}>
    <div className="linked-room-head"><button className="tr-detail-button" onClick={onBack}><ArrowLeft size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Bots</span></button>
      <h2><Users size={15} aria-hidden="true" />{team.name} team room</h2><span className="tr-spacer" />
      <button className="tr-detail-button" title="Read the room again" disabled={busy} onClick={read}><RotateCcw size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Refresh</span></button></div>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
    {note && <p className="muted" role="status">{note}</p>}
    {!room && !error && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h3>Reading the room on {computer.name}…</h3></div>}
    {room?.unreadable && <p className="error-message" role="alert">This room’s log could not be read on {computer.name}.</p>}
    {room && <RoomLog room={room} busy={busy} onStop={stop} />}
    {room && <div className="linked-room-box"><textarea className="ui-input" rows={3} aria-label={`Message for ${team.name}`} placeholder={`Ask ${team.name}. Start with @name to send it to one bot.`} value={text} disabled={busy || room.teamsUnread === true} onChange={(event) => setText(event.target.value)} onKeyDown={onKey} />
      <button className="button primary" disabled={busy || !text.trim() || room.teamsUnread === true} onClick={send}>{busy ? <LoaderCircle className="spin" aria-hidden="true" /> : <Send aria-hidden="true" />}Send</button></div>}
    {team.paused && <p className="muted">This team is paused on {computer.name}, so a message to it is refused. Resume it there.</p>}
  </section>;
}
const RUN_WORDS: Record<string, string> = { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', missed: 'Missed', held: 'Not sent (chat busy)', limited: 'Rate limited' };
const LEARNED_STATUS: Record<NonNullable<LinkedBot['learned']>[number]['status'], string> = { saved: 'in effect', pending: 'waiting for the person', offered: 'offered as a skill', undone: 'undone' };
type Act = (action: RemoteBotAction, done: string, undo?: { action: RemoteBotAction; done: string }) => void;
/** What a bot learned, newest first, to read: what waits is approved or dismissed on its card; a skill's text is read in the bot's Skills (LinkedBotSkills). */
export function LinkedLearned({ bot }: { bot: Pick<LinkedBot, 'name' | 'learned'> }) {
  if (!bot.learned?.length) return null;
  return <details className="linked-bot-learned"><summary>What {bot.name} learned ({bot.learned.length})</summary>{bot.learned.map((item, index) => <div key={index}><p className="muted">{item.kind === 'skill' ? 'Skill' : 'Lesson'} · {item.routine} · {ago(item.at)} · {LEARNED_STATUS[item.status]}</p>{item.text && <p className="linked-note-body">{item.text}</p>}</div>)}</details>;
}
/** One bot as the computer's Bots page has it: what it is doing, its runs, routines to run now, what waits for the person, and its chat. */
export function LinkedBotCard({ bot, pausedAll, act, openChat, openSkills, connected }: { bot: LinkedBot; pausedAll: boolean; act: Act; openChat: (bot: LinkedBot) => void; openSkills: (bot: LinkedBot) => void; connected: boolean }) {
  const paused = botPausedNote(bot, pausedAll);
  return <li className="linked-bot-card"><div className="linked-bot-card-head"><span className="ui-avatar small" aria-hidden="true">{bot.name.slice(0, 1).toUpperCase()}</span><strong>{bot.name}</strong><span className="muted">{bot.doing ?? botStateWords(bot, pausedAll)}</span><span className="tr-spacer" />
    {bot.chat !== false && <button className="tr-detail-button" disabled={!connected} aria-label={`Open ${bot.name}’s chat`} onClick={() => openChat(bot)}><MessagesSquare size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Chat</span></button>}
    <button className="tr-detail-button" disabled={!connected} aria-label={`Open ${bot.name}’s skills`} onClick={() => openSkills(bot)}><Sparkles size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Skills</span></button>
    <button className="tr-detail-button" disabled={!connected} aria-label={`${bot.paused ? 'Resume' : 'Pause'} ${bot.name}`} onClick={() => act({ action: bot.paused ? 'resume' : 'pause', botId: bot.id }, bot.paused ? `${bot.name} resumed.` : `${bot.name} paused.`)}><span className="tr-detail-label">{bot.paused ? 'Resume' : 'Pause'}</span></button></div>
    <p className="muted">{[bot.title, bot.agent].filter(Boolean).join(' · ')}{bot.lastRun && <> · Last run {ago(bot.lastRun.at)}: <span className={bot.lastRun.result === 'failed' || bot.lastRun.result === 'missed' ? 'error-message' : undefined}>{RUN_WORDS[bot.lastRun.result] ?? bot.lastRun.result}</span></>}{bot.nextAt && ` · Next ${new Date(bot.nextAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`}</p>
    {bot.problem && <p className="error-message">{bot.problem}. Put this right on its Bots page.</p>}
    {paused && <p className="muted" role="status">{paused}</p>}
    {bot.routines.map((routine) => <p key={routine.id} className="linked-bot-routine"><span><strong>{routine.name}</strong> · {routine.trigger}{routine.paused && ' · Off: runs only with Run now'}</span>
      <button className="tr-detail-button" disabled={!connected || pausedAll || bot.state === 'paused'} aria-label={`Run ${routine.name} now`} onClick={() => act({ action: 'run', botId: bot.id, routineId: routine.id }, `${routine.name} is running. Its answer goes to ${bot.name}’s chat.`)}><Play size={12} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Run now</span></button></p>)}
    {bot.waiting?.map((item) => <div key={`${item.kind}-${item.id}`} className="linked-bot-waiting"><p><strong>{item.kind === 'lesson' ? 'Wants to keep a lesson' : `Offers a skill for ${item.routine}`}</strong> <span className="muted">{item.kind === 'lesson' ? `${item.routine} · ` : ''}{ago(item.at)}</span></p>
      {item.kind === 'lesson' ? <p className="linked-note-body">{item.text}</p> : <p className="muted">Its text is in {bot.name}’s Skills.</p>}
      <div className="linked-settings-actions">{item.kind === 'skill' && <button className="button primary small" disabled={!connected} aria-label={`Read ${bot.name}’s skill from ${item.routine}`} onClick={() => openSkills(bot)}>Read skill</button>}{item.kind === 'lesson' && <button className="button primary small" disabled={!connected} aria-label={`Approve ${bot.name}’s lesson from ${item.routine}`} onClick={() => act({ action: 'lesson-approve', botId: bot.id, id: item.id }, `Approved: ${bot.name} keeps the lesson.`)}>Approve</button>}
        <button className="button secondary small" disabled={!connected} aria-label={`Dismiss ${bot.name}’s ${item.kind} from ${item.routine}`} onClick={() => item.kind === 'lesson' ? act({ action: 'lesson-dismiss', botId: bot.id, id: item.id }, 'Lesson dismissed.', { action: { action: 'lesson-undismiss', botId: bot.id, id: item.id }, done: 'The lesson waits for the person again.' }) : act({ action: 'skill-dismiss', botId: bot.id, routineId: item.id }, 'Skill dismissed: it is not offered again until the routine changes.')}>Dismiss</button></div></div>)}
    <LinkedLearned bot={bot} /></li>;
}
/**
 * A bot's skills on another computer (docs/bots.md, section 24.9), the owner's decision of 2026-12-19: each with its text, to
 * add, edit and remove, and the skills its runs offer, read in full to approve (or edit first). The computer there keeps the
 * bot and its rules (20 skills, 20,000 characters of text each) and words a refusal itself; this checks the same limits first.
 */
export function LinkedBotSkills({ computer, bot, onBack }: { computer: LinkedComputer; bot: Pick<LinkedBot, 'id' | 'name'>; onBack: () => void }) {
  const [data, setData] = useState<LinkedSkills | null>(null); const [error, setError] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [problem, setProblem] = useState('');
  const [form, setForm] = useState<{ replaces?: string; offer?: string; skill: RemoteSkill } | null>(null); const [removing, setRemoving] = useState<string | null>(null);
  const read = () => workbench<LinkedSkills>({ action: 'linked-bot-skills', id: computer.id, botId: bot.id }).then((answer) => { setData(answer); setError(''); }).catch((reason: Error) => setError(reason.message));
  useEffect(() => { setData(null); setForm(null); void read(); }, [computer.id, bot.id]);
  async function run(send: () => Promise<unknown>, done: string) { setBusy(true); setNote(''); setError(''); try { await send(); setNote(done); await read(); return true; } catch (reason) { setError((reason as Error).message); return false; } finally { setBusy(false); } }
  const approve = (routineId: string, skill: RemoteSkill) => run(() => workbench({ action: 'linked-bot-action', id: computer.id, request: { action: 'skill-approve', botId: bot.id, routineId, skill: { name: skill.name.trim(), description: skill.description, instructions: skill.instructions } } }), `${skill.name.trim()} is saved as one of ${bot.name}’s skills.`);
  const manage = (request: RemoteSkillManage, done: string) => run(() => workbench<RemoteBotManaged>({ action: 'linked-bot-manage', id: computer.id, request }), done);
  const save = () => {
    if (!form || !data) return;
    if (form.offer) { const found = skillProblem(form.skill, []); if (found) { setProblem(found); return; } setProblem(''); void approve(form.offer, form.skill).then((ok) => { if (ok) setForm(null); }); return; }
    const request = skillManage(bot.id, form.replaces, form.skill, data.skills); if ('problem' in request) { setProblem(request.problem); return; } setProblem('');
    void manage(request as RemoteSkillManage, `${form.skill.name.trim()} is saved.`).then((ok) => { if (ok) setForm(null); });
  };
  const set = (next: RemoteSkill) => form && setForm({ ...form, skill: next });
  return <section className="linked-room" aria-label={`${bot.name}’s skills on ${computer.name}`}>
    <div className="linked-room-head"><button className="tr-detail-button" onClick={onBack}><ArrowLeft size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Bots</span></button><h2><Sparkles size={15} aria-hidden="true" />{bot.name}’s skills</h2><span className="tr-spacer" />
      <button className="tr-detail-button" title="Read the skills again" disabled={busy} onClick={() => void read()}><RotateCcw size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Refresh</span></button></div>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
    {note && <p className="muted" role="status">{note}</p>}
    {!data && !error && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h3>Reading {bot.name}’s skills on {computer.name}…</h3></div>}
    {data && <>
      {data.skills.length ? <ul className="linked-skills">{data.skills.map((skill) => <li key={skill.name} className="linked-bot-waiting"><p><strong>{skill.name}</strong>{skill.description && <> <span className="muted">{skill.description}</span></>}</p><details><summary>Read the skill</summary><p className="linked-note-body">{skill.instructions}</p></details>
        {removing === skill.name ? <div className="linked-settings-actions" role="group" aria-label={`Remove the skill ${skill.name}?`}><span>Remove the skill {skill.name}?</span><button className="button primary small" disabled={busy || !computer.connected} onClick={() => { setRemoving(null); void manage({ action: 'skill-remove', botId: bot.id, name: skill.name }, `${skill.name} was removed.`); }}>Remove</button><button className="button secondary small" onClick={() => setRemoving(null)}>Keep it</button></div>
          : <div className="linked-settings-actions"><button className="button secondary small" disabled={busy || !computer.connected} aria-label={`Edit the skill ${skill.name}`} onClick={() => { setProblem(''); setForm({ replaces: skill.name, skill }); }}>Edit</button><button className="button secondary small" disabled={busy || !computer.connected} aria-label={`Remove the skill ${skill.name}`} onClick={() => setRemoving(skill.name)}>Remove</button></div>}</li>)}</ul> : <p className="muted">{bot.name} has no skills yet. A skill is a how-to the bot follows every time.</p>}
      {!form && data.skills.length < MAX_BOT_SKILLS && <div className="linked-settings-actions"><button className="button secondary small" disabled={busy || !computer.connected} onClick={() => { setProblem(''); setForm({ skill: { name: '', description: '', instructions: '' } }); }}>Add a skill</button></div>}
      {form && <div className="linked-bot-waiting" role="group" aria-label="Skill"><p><strong>{form.offer ? 'Review the offered skill' : form.replaces !== undefined ? `Edit ${form.replaces}` : 'New skill'}</strong></p>
        <label className="ui-field">Name<input className="ui-input" aria-label="Skill name" maxLength={SKILL_NAME_MAX} value={form.skill.name} onChange={(event) => set({ ...form.skill, name: event.target.value })} /></label>
        <label className="ui-field">When to use it<input className="ui-input" aria-label="Skill use" maxLength={SKILL_USE_MAX} value={form.skill.description} onChange={(event) => set({ ...form.skill, description: event.target.value })} /></label>
        <label className="ui-field">The skill’s steps and rules<textarea className="ui-input" aria-label="Skill text" rows={8} maxLength={SKILL_TEXT_MAX} value={form.skill.instructions} onChange={(event) => set({ ...form.skill, instructions: event.target.value })} /></label>
        {problem && <p className="error-message" role="alert">{problem}</p>}
        <div className="linked-settings-actions"><button className="button primary small" disabled={busy || !computer.connected} onClick={save}>{form.offer ? 'Approve skill' : 'Save skill'}</button><button className="button secondary small" onClick={() => { setForm(null); setProblem(''); }}>Cancel</button></div></div>}
      {data.offered.length > 0 && <><h3>Skills it offers</h3><ul className="linked-skills">{data.offered.map((offer) => <li key={offer.routineId} className="linked-bot-waiting"><p><strong>{offer.skill.name}</strong> <span className="muted">Drafted from {offer.routine}{offer.skill.description && `. ${offer.skill.description}`}</span></p><p className="linked-note-body">{offer.skill.instructions}</p>
        <div className="linked-settings-actions"><button className="button primary small" disabled={busy || !computer.connected} aria-label={`Approve the skill from ${offer.routine}`} onClick={() => void approve(offer.routineId, offer.skill)}>Approve</button><button className="button secondary small" disabled={busy || !computer.connected} aria-label={`Edit the skill from ${offer.routine} first`} onClick={() => { setProblem(''); setForm({ offer: offer.routineId, skill: offer.skill }); }}>Edit first</button></div></li>)}</ul></>}
    </>}
  </section>;
}
/**
 * A bot's own chat on another computer (docs/bots.md, section 22): the conversation shown, written to and its approvals
 * answered as a channel's chat is. Running there it follows its events; stopped, its saved conversation shows and a message
 * to it starts it there (the computer holds the message when all its bots' chats are busy). It starts and stops by itself
 * there, so it is asked again every 15 seconds while the window is shown, and drawn again for its new run.
 */
export function LinkedBotChat({ computer, bot, onBack }: { computer: LinkedComputer; bot: Pick<LinkedBot, 'id' | 'name'>; onBack: () => void }) {
  const [chat, setChat] = useState<LinkedBotChatOpen | null>(null); const [error, setError] = useState(''); const [note, setNote] = useState('');
  const keyOf = linkedChatKey(computer.id); const shown = useRef<string>('');
  const read = (saved: boolean) => workbench<LinkedBotChatOpen>({ action: 'linked-bot-chat-open', id: computer.id, botId: bot.id, saved });
  useEffect(() => {
    let live = true; setChat(null); setError('');
    read(true).then(async (opened) => {
      if (!live) return;
      const agent = opened.agentName ?? (opened.engine === 'codex' ? 'Codex' : opened.engine === 'claude' ? 'Claude' : 'Agent');
      showSaved(keyOf(opened.sessionId), opened.saved, agent);
      if (opened.running) await workbench<ChatReplay>({ action: 'linked-chat-history', id: computer.id, sessionId: opened.sessionId }).then((replay) => receiveReplay(replay, keyOf)).catch(() => {});
      if (live) { shown.current = `${opened.runId}:${opened.running}`; setChat(opened); }
    }).catch((reason: Error) => { if (live) setError(reason.message); });
    const timer = setInterval(() => { if (document.hidden) return; void read(false).then((next) => { if (live && `${next.runId}:${next.running}` !== shown.current) { shown.current = `${next.runId}:${next.running}`; setChat((was) => was ? { ...was, runId: next.runId, running: next.running } : was); } }, () => {}); }, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, [computer.id, bot.id]);
  const send = async (request: ChatRequest) => { await workbench({ action: 'linked-chat', id: computer.id, request }); };
  const wake = async (text: string, images: ChatImage[]) => {
    const answer = await workbench<{ queued?: true }>({ action: 'linked-bot-chat-say', id: computer.id, botId: bot.id, text, images }); if (answer.queued) setNote('All of that computer’s bots’ chats are busy: your message goes as soon as one is free.');
    for (let tries = 0; tries < 60; tries++) { const next = await read(false).catch(() => undefined); if (next?.running) { shown.current = `${next.runId}:${next.running}`; setChat((was) => was ? { ...was, runId: next.runId, running: true } : was); return; } await new Promise((resolve) => setTimeout(resolve, 1000)); }
  };
  return <section className="linked-room" aria-label={`${bot.name}’s chat on ${computer.name}`}>
    <div className="linked-room-head"><button className="tr-detail-button" onClick={onBack}><ArrowLeft size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Bots</span></button><h2><MessagesSquare size={15} aria-hidden="true" />{bot.name}’s chat</h2></div>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
    {note && <p className="muted" role="status">{note}</p>}
    {!chat && !error && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h3>Opening {bot.name}’s chat on {computer.name}…</h3></div>}
    {chat?.workspace && <p className="muted" role="status">{bot.name}’s chat is a channel on {computer.name}. Open it from Channels once it runs there.</p>}
    {chat && !chat.workspace && <div className="linked-bot-chat"><RemoteChat sessionId={chat.sessionId} runId={chat.runId} engine={chat.engine} running={chat.running} {...(chat.agentName ? { agentName: chat.agentName } : {})} keyOf={keyOf} className="linked-chat" send={send} wake={wake} /></div>}
  </section>;
}
/**
 * Another computer's bots by team, as the computer's Bots page and the phone have them: what each is doing, its last and
 * next run, its routines (Run now), what it learned, and what waits for the person (approve, dismiss, undo). Pause a bot, a
 * team or all, open a team's room or a bot's chat. Every change is made there and worded there when refused. Read when it opens.
 */
export function LinkedBotTeamsView({ computer, onChannels }: { computer: LinkedComputer; onChannels: () => void }) {
  const [data, setData] = useState<LinkedBotTeams | null>(null); const [error, setError] = useState(''); const [open, setOpen] = useState<string | null>(null); const [chat, setChat] = useState<Pick<LinkedBot, 'id' | 'name'> | null>(null); const [skills, setSkills] = useState<Pick<LinkedBot, 'id' | 'name'> | null>(null); const [note, setNote] = useState<{ text: string; undo?: { action: RemoteBotAction; done: string } | { undoId: string; done: string } } | null>(null);
  const refresh = () => workbench<LinkedBotTeams>({ action: 'linked-bot-teams', id: computer.id }).then((answer) => { setData(answer); setError(''); }).catch((reason: Error) => setError(reason.message));
  const load = () => { setError(''); setData(null); void refresh(); };
  useEffect(() => { setOpen(null); setChat(null); setSkills(null); load(); }, [computer.id]);
  const act: Act = (action, done, undo) => { setNote(null); void botAct(() => workbench({ action: 'linked-bot-action', id: computer.id, request: action }), done, undo, setNote, () => void refresh()); };
  const team = data?.teams.find((item) => item.key === open);
  if (chat) return <LinkedBotChat computer={computer} bot={chat} onBack={() => { setChat(null); void refresh(); }} />;
  if (skills) return <LinkedBotSkills computer={computer} bot={skills} onBack={() => { setSkills(null); void refresh(); }} />;
  if (team) return <LinkedTeamRoom computer={computer} team={team} onBack={() => setOpen(null)} />;
  return <section className="linked-bots" aria-label={`Bots on ${computer.name}`}>
    <div className="linked-history-head"><button className="tr-detail-button" onClick={onChannels}><ArrowLeft size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Channels</span></button><span className="tr-spacer" />
      {data && data.teams.some((item) => item.bots.length) && <button className="tr-detail-button" disabled={!computer.connected} onClick={() => act({ action: data.pausedAll ? 'resume-all' : 'pause-all' }, data.pausedAll ? 'Bots resumed.' : 'Every bot is paused.')}><span className="tr-detail-label">{data.pausedAll ? 'Resume all' : 'Pause all'}</span></button>}
      <button className="tr-detail-button" title="Read the list again" disabled={data === null && !error} onClick={load}><RotateCcw size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Refresh</span></button></div>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
    {note && <p className="muted" role="status">{note.text}{note.undo && 'action' in note.undo && (() => { const undo = note.undo; return <> <button className="button secondary small" onClick={() => act(undo.action, undo.done)}>Undo</button></>; })()}</p>}
    {!error && data === null && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h3>Reading {computer.name}’s bots…</h3></div>}
    {data && !data.teams.some((item) => item.bots.length || !item.own) && <div className="ui-empty linked-empty"><Bot aria-hidden="true" /><h3>No bots on {computer.name}</h3><p>Bots are made on its Bots page.</p></div>}
    {data?.teams.map((item) => <div key={item.key} className="linked-bot-team"><div className="linked-bot-team-head"><h3>{item.name}</h3>
      {!item.own && item.bots.length > 0 && <button className="tr-detail-button" onClick={() => setOpen(item.key)}><Users size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Open team room</span></button>}
      {!item.own && <button className="tr-detail-button" disabled={!computer.connected} aria-label={`${item.paused ? 'Resume' : 'Pause'} the team ${item.name}`} onClick={() => act({ action: item.paused ? 'team-resume' : 'team-pause', team: item.key }, item.paused ? `${item.name} resumed: its bots’ schedules go on from now.` : `${item.name} paused.`)}><span className="tr-detail-label">{item.paused ? 'Resume the team' : 'Pause the team'}</span></button>}</div>
      <p className="muted">{linkedTeamLine(item)}</p>
      {item.bots.length > 0 && <ul className="linked-bot-list">{item.bots.map((bot) => <LinkedBotCard key={bot.id} bot={bot} pausedAll={data.pausedAll} act={act} connected={computer.connected} openChat={setChat} openSkills={setSkills} />)}</ul>}</div>)}
    {data && <p className="muted">Bots and teams are made and set up on {computer.name}’s Bots page.</p>}
  </section>;
}
