import { useEffect } from 'react';
import { create } from 'zustand';
import type { HealthLevel, HealthUse, SystemHealth } from '../../shared/system-health';
import type { UsageRecord } from '../../shared/hub';
import type { Session } from '../../shared/types';
import { workbench } from '../runtime/workbench';
import { channelState, usageFor } from './channel-state';
import { leadOf } from './workspace-store';

/** The computer's level, for the word beside System health in the sidebar. The page keeps its own readings. */
export const useHealthLevel = create<{ level: HealthLevel }>(() => ({ level: 'fine' }));
/** Asks the host every 30 s, as often as it measures by itself. */
export function useHealthWatch() {
  useEffect(() => {
    if (!window.codingHub) return; const ask = () => void workbench<{ level: HealthLevel }>({ action: 'system-health' }).then(({ level }) => useHealthLevel.setState({ level }), () => {});
    ask(); const timer = setInterval(ask, 30_000); return () => clearInterval(timer);
  }, []);
}

/** 900 MB, 1.9 GB, 188 GB. */
export function size(mb: number): string { return mb < 1000 ? `${Math.round(mb)} MB` : mb / 1024 < 100 ? `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(mb / 1024).toLocaleString()} GB`; }
export const COMPUTER = { mac: 'This Mac', windows: 'This PC', other: 'This computer' } as const;

/** One line of the page's list. `session`: the window's channel it is, with a Round Table's seats counted in their lead's. */
export interface HealthRow extends HealthUse { session: Session | null; working: boolean; idleMinutes: number | null }
/** What Trace knows of first, the largest at the top; everything else on the computer is the last line. */
export function healthRows(health: SystemHealth, sessions: Session[], usage: UsageRecord[], now = Date.now()): HealthRow[] {
  const rows = new Map<string, HealthRow>();
  for (const use of health.uses) {
    const own = use.sessionId ? sessions.find((session) => session.id === use.sessionId) ?? null : null; const session = own ? leadOf(sessions, own.id) ?? own : null; const id = session?.id ?? use.id;
    const row = rows.get(id); if (row) { row.memory += use.memory; row.cpu = row.cpu === null && use.cpu === null ? null : Math.round(((row.cpu ?? 0) + (use.cpu ?? 0)) * 10) / 10; continue; }
    const state = session ? channelState({ ...session, unseen: false }) : null; const last = session ? usageFor(session, usage)?.lastReply ?? null : null;
    rows.set(id, { ...use, id, ...(session ? { engine: session.config.engine } : {}), session, working: state === 'working' || state === 'waiting' || state === 'starting', idleMinutes: state === 'ready' && last ? Math.max(0, Math.floor((now - Date.parse(last)) / 60_000)) : null });
  }
  return [...rows.values()].sort((a, b) => b.memory - a.memory);
}
/** What no line above accounts for. Nothing is said below zero: a program's own count includes what was moved to disk. */
export const otherMemory = (health: SystemHealth) => health.memory.used === null ? null : Math.max(0, health.memory.used - health.uses.reduce((all, use) => all + use.memory, 0));
export const otherCpu = (health: SystemHealth) => health.cpu === null || !health.uses.some((use) => use.cpu !== null) ? null : Math.max(0, Math.round((health.cpu - health.uses.reduce((all, use) => all + (use.cpu ?? 0), 0)) * 10) / 10);
/** Idle this long, a channel is offered to be stopped when memory is short. */
export const IDLE_MINUTES = 10;
/** Never a plain terminal, whose work Trace cannot see, nor a Round Table, whose table would close; and only a running channel whose last reply it knows. */
export const idleRows = (rows: HealthRow[]) => rows.filter((row) => row.session?.status === 'running' && row.session.config.engine !== 'shell' && !row.session.roundTable && !row.working && row.idleMinutes !== null && row.idleMinutes >= IDLE_MINUTES);

/** The line at the top: whether the computer is fine, and what would help when it is not. */
export function healthVerdict(health: SystemHealth, idle: HealthRow[]): { level: HealthLevel; title: string; text: string } {
  const { used, total } = health.memory; const what = COMPUTER[health.platform]; const free = used === null ? null : Math.max(0, total - used); const also: string[] = [];
  const { graphics, disk } = health; if (graphics && !graphics.shared && graphics.used !== null && graphics.total && graphics.used / graphics.total > .92) also.push('Graphics memory is nearly full, so a model may run slowly or not load.');
  if (disk && (disk.free < 10_240 || disk.free / disk.total < .03)) also.push(`Only ${size(disk.free)} of disk space is left.`);
  if (health.slowedByHeat) also.push('The processor is slowed down because it is hot.');
  const say = (level: HealthLevel, title: string, ...text: string[]) => ({ level: level === 'fine' && also.length ? 'busy' as const : level, title, text: [...text, ...also].join(' ') });
  if (health.level === 'low') return say('low', `${what} is short of memory`, idle.length ? `Stopping ${idle.length === 1 ? 'the idle channel' : `the ${idle.length} idle channels`} frees up to ${size(idle.reduce((all, row) => all + row.memory, 0))}. ${idle.length === 1 ? 'Its chat stays' : 'Their chats stay'}, and you can go on later. Anything ${idle.length === 1 ? 'it' : 'they'} left running stops too.` : 'Close apps you do not need, or wait for a channel to finish.');
  if (health.level === 'busy') return say('busy', `${what}’s memory is filling up`, `${free === null ? '' : `${size(free)} is free. `}Nothing is slowed down yet.`);
  return say('fine', also.length ? `${what} needs a look` : `${what} has memory to spare`, free === null ? '' : `${size(free)} of memory is free.`);
}
