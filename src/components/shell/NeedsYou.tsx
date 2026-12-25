import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspaceStore } from '../../state/workspace-store';
import { useHubStore } from '../../state/hub-store';
import { useTaskStore } from '../../state/task-store';
import { useChatStore } from '../../state/chat-store';
import { needsYou, waited, type NeedsYouItem } from '../../state/needs-you';
import { jumpToChannel } from './StatusBar';
import { forgetTable } from '../../runtime/round-table';
import { showLinkedBot, showLinkedChannel, useLinkedStore } from '../../state/linked-store';
import { useHandoffStore } from '../../state/handoff-store';
import { useBotChats } from '../../state/bot-chats';
import { openBotPage, refreshBots, useBotStore } from '../../state/bot-store';
import { useBotWindow } from '../../state/bot-window';

const ACTION: Record<NeedsYouItem['action'], string> = { answer: 'Answer', retry: 'Open channel', handoff: 'Write handoff', tasks: 'Open Tasks', 'save-findings': 'Save to memory', open: 'Open channel', bot: 'Open bot' };

/** Takes the person to what waits: the channel, the task, the bot, or the other computer. */
export function goToNeed(item: NeedsYouItem) {
  if (item.action === 'save-findings' && item.sessionId) { /* As closing a table does: the findings, then any tasks still waiting there back to To do, then the record. */ void forgetTable(item.sessionId); }
  else if (item.computerId && item.botId) showLinkedBot(item.computerId, item.botId); else if (item.computerId) showLinkedChannel(item.computerId, item.sessionId);
  else if (item.botId) openBotPage(item.botId);
  else if (item.action === 'tasks') useWorkspaceStore.getState().setView('tasks'); else if (item.action === 'handoff') useWorkspaceStore.getState().setView('memory'); else if (item.sessionId) jumpToChannel(item.sessionId);
}
/** Everything waiting for the person, kept current: the sidebar's Needs you and the status bar's list. */
export function useNeeds(): NeedsYouItem[] {
  const sessions = useWorkspaceStore((s) => s.sessions); const records = useHubStore((s) => s.usage); const tasks = useTaskStore((s) => s.tasks); const computers = useLinkedStore((s) => s.computers);
  // Each chat's table only: a reply streaming in changes its thread once a frame, and that need not draw the list again.
  const tables = useChatStore(useShallow((s) => Object.fromEntries(Object.entries(s.threads).map(([id, thread]) => [id, thread.table]))));
  const phases = useHandoffStore((s) => s.bySession); const automaticMemory = useHubStore((s) => s.preferences.automaticMemory);
  const bots = useBotChats(useShallow((s) => Object.values(s.chats)));
  const views = useBotStore((s) => s.data.bots); const elsewhere = useLinkedStore((s) => s.bots);
  return needsYou(sessions, records, tasks, tables, computers, { phases, automaticMemory }, bots, views, elsewhere);
}
/** Keeps what the bots wait for current, sidebar or not. The Bots page watches its own list; elsewhere changes are listened for, without reading the teams' conversations. */
export function useBotNews() {
  const page = useWorkspaceStore((s) => s.activeView === 'bots'); const poppedOut = useBotWindow((s) => Boolean(s.child)); const showing = page || poppedOut;
  useEffect(() => { if (showing || !window.codingHub) return; void refreshBots(); return window.codingHub.onBotsChanged?.(() => void refreshBots()); }, [showing]);
}

/**
 * "Needs you · N" in the status bar: one list of everything waiting for the person, on this computer and linked ones,
 * each with its next step. It is the bar's only alert: a second chip naming the first channel (before 1.30.2) said the same twice.
 */
export function NeedsYouCell() {
  const [open, setOpen] = useState(false); const [, tick] = useState(0); const box = useRef<HTMLDivElement>(null);
  const items = useNeeds();
  // Waiting times stay current while the list is open; Escape or a click elsewhere closes it.
  useEffect(() => { if (!open) return; const timer = setInterval(() => tick((n) => n + 1), 30000); const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) { setOpen(false); /* Escape from inside the list hands the focus back to the button that opened it, instead of losing it to the page (audit 1.72 A5). */ if (e instanceof KeyboardEvent && box.current?.contains(document.activeElement)) box.current.querySelector<HTMLElement>('.needs-you-cell')?.focus(); } }; window.addEventListener('mousedown', close); window.addEventListener('keydown', close); return () => { clearInterval(timer); window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); }; }, [open]);
  if (!items.length) return null;
  const go = (item: NeedsYouItem) => { setOpen(false); goToNeed(item); };
  return <div className="needs-you" ref={box}>
    {/* The separator is not drawn (the count is a pill), but it stays in the button's name: "Needs you · 2". */}
    <button className="tr-sb-cell needs-you-cell" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} title={items.map((item) => item.title).join('\n')}>Needs you<span className="needs-you-sep"> · </span><span className="ui-count waiting">{items.length}</span></button>
    {open && <div className="needs-you-list" role="dialog" aria-label="Needs you">{/* Named, so the list does not read as a notice that came up by itself. */}<p className="needs-you-head" aria-hidden="true">Needs you · {items.length}</p><ol>{items.map((item) => <li key={item.key} className={`needs-you-${item.kind}`}>
      <div><strong>{item.title}</strong>{item.since && <small className="tnum"> · waiting {waited(item.since)}</small>}<p>{item.detail}</p></div>
      <button className={`button small ${item.action === 'answer' ? 'waiting' : ''}`} onClick={() => go(item)}>{ACTION[item.action]}</button>
    </li>)}</ol></div>}
  </div>;
}
