import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, Bot, CircleAlert, LoaderCircle, RotateCcw, Send, Square, Users } from 'lucide-react';
import type { LinkedBotTeams, LinkedComputer, RemoteRoom, RemoteRoomMessage, RemoteRoomRequest } from '../../../shared/remote';
import { ROOM_STATE_WORD, stopWords, tooLong, workTitle } from '../../../shared/bot-room';
import { workbench } from '../../runtime/workbench';
import { timeOf } from '../bots/TeamRoom';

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
/**
 * Another computer's bots by team (the phone's Bots screen, read here) and each team's room. Pausing and every other
 * change to a bot is made on that computer's Bots page; this only reads them and writes to a room. Read when it opens.
 */
export function LinkedBotTeamsView({ computer, onChannels }: { computer: LinkedComputer; onChannels: () => void }) {
  const [data, setData] = useState<LinkedBotTeams | null>(null); const [error, setError] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const load = () => { setError(''); setData(null); void workbench<LinkedBotTeams>({ action: 'linked-bot-teams', id: computer.id }).then(setData).catch((reason: Error) => setError(reason.message)); };
  useEffect(() => { setOpen(null); load(); }, [computer.id]);
  const team = data?.teams.find((item) => item.key === open);
  if (team) return <LinkedTeamRoom computer={computer} team={team} onBack={() => setOpen(null)} />;
  return <section className="linked-bots" aria-label={`Bots on ${computer.name}`}>
    <div className="linked-history-head"><button className="tr-detail-button" onClick={onChannels}><ArrowLeft size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Channels</span></button><span className="tr-spacer" />
      <button className="tr-detail-button" title="Read the list again" disabled={data === null && !error} onClick={load}><RotateCcw size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Refresh</span></button></div>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
    {!error && data === null && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h3>Reading {computer.name}’s bots…</h3></div>}
    {data && !data.teams.some((item) => item.bots.length || !item.own) && <div className="ui-empty linked-empty"><Bot aria-hidden="true" /><h3>No bots on {computer.name}</h3><p>Bots are made on its Bots page.</p></div>}
    {data?.teams.map((item) => <div key={item.key} className="linked-bot-team"><div className="linked-bot-team-head"><h3>{item.name}</h3>{!item.own && <button className="tr-detail-button" onClick={() => setOpen(item.key)}><Users size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Open team room</span></button>}</div>
      <p className="muted">{linkedTeamLine(item)}</p>
      {item.bots.length > 0 && <ul className="ui-list">{item.bots.map((bot) => <li key={bot.id} className="ui-row"><span className="ui-row-main"><strong>{bot.name}</strong><small>{[bot.title, bot.doing].filter(Boolean).join(' · ')}</small></span></li>)}</ul>}</div>)}
    {data && <p className="muted">Bots and teams are changed on {computer.name}’s Bots page; a bot’s own chat is read and answered there.</p>}
  </section>;
}
