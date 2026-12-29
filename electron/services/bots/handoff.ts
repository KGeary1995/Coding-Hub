import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { HANDOFF_BURST, HANDOFF_COOLDOWN_MS, HANDOFF_WINDOW_MS, MAX_CHAIN_STEPS, MAX_HANDOFF_LOG, MAX_ROOM_JOBS, MAX_ROOM_STEPS } from '../../../shared/bot-handoff';
import { load, save } from '../workbench/local-store';

/**
 * The host's side of bot-to-bot hand-off (docs/bots.md, section 16): the receiver's stable virtual routine id, and the log
 * in `bots/handoffs.json` (the newest 500 hand-offs, sent and refused), from which the guards are read, so a restart keeps
 * them: a chain's steps and loops, each sender's 20 in 300 s and its 600 s cooldown.
 */
const FILE = 'handoffs.json';
/** A UUIDv5 (RFC 9562): the SHA-1 of the namespace's bytes and the name, with the version and variant bits set. */
export function uuidV5(name: string, namespace: string): string {
  const bytes = createHash('sha1').update(Buffer.from(namespace.replace(/-/g, ''), 'hex')).update(name, 'utf8').digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50; bytes[8] = (bytes[8] & 0x3f) | 0x80; const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/** A receiver's jobs run as one routine that is never saved: its id, the same for good, so run records, the queue, budgets and learning work unchanged. */
export const handoffRoutineId = (botId: string) => uuidV5('handoff', botId);
/** A bot's Team room requests run as one routine that is never saved, likewise (docs/bots.md, section 23). */
export const roomRoutineId = (botId: string) => uuidV5('room', botId);
/** What agents in channels send it runs as one routine that is never saved, likewise (docs/bots.md, section 26). */
export const channelRoutineId = (botId: string) => uuidV5('channel', botId);
/** The sender such a message is counted under in the log: its channel, whichever bot it writes to. */
export const channelSenderId = (sessionId: string) => uuidV5(sessionId, '6f0a2c1e-9d4b-4c57-8a3e-2b7d1f5e9c60');
/** A chain's id: the first 8 hex of the run that started it. */
export const chainOf = (runId: string) => runId.replace(/-/g, '').slice(0, 8).toLowerCase();
export const jobHash = (job: string) => createHash('sha256').update(job.toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');

export type HandoffRefusal = 'paused-all' | 'chain' | 'self' | 'unknown' | 'ambiguous' | 'not-accepted' | 'paused' | 'loop' | 'rate' | 'cooldown' | 'empty' | 'too-long' | 'outside' | 'log' | 'table' | 'jobs';
const entrySchema = z.object({ chain: z.string().regex(/^[0-9a-f]{8}$/), step: z.number().int().min(1).max(Math.max(MAX_CHAIN_STEPS, MAX_ROOM_STEPS) + 1), from: z.uuid(), to: z.uuid().nullable(), toName: z.string().max(200), job: z.string().regex(/^[0-9a-f]{64}$/),
  runIds: z.array(z.uuid()).min(1).max(2), at: z.iso.datetime(), result: z.enum(['sent', 'refused']), refusedWhy: z.string().max(300).optional(), code: z.string().max(40).optional(), untrusted: z.boolean() }).strict();
export type HandoffEntry = z.infer<typeof entrySchema>;
const logSchema = z.object({ entries: z.array(entrySchema).max(MAX_HANDOFF_LOG) }).strict();

/** The same entry in the file and in memory. */
const keyOf = (entry: HandoffEntry) => `${entry.chain}|${entry.runIds[0]}|${entry.result}|${entry.at}`;
export class HandoffLog {
  private folder: string;
  /**
   * The entries this Trace wrote, newest 500, so the guards hold from memory when the file cannot be read (it is then taken
   * as empty, and the next write replaces it): a log made unreadable never resets a chain or a sender's count.
   */
  private memory: HandoffEntry[] = [];
  constructor(root: string, private now = () => new Date()) { this.folder = path.join(root, 'bots'); }
  private file(): HandoffEntry[] { try { return load(this.folder, FILE, logSchema, { entries: [] }).entries; } catch { return []; } }
  /** The file's entries with those in memory it lacks, oldest first. */
  entries(): HandoffEntry[] { const file = this.file(); const known = new Set(file.map(keyOf)); return [...file, ...this.memory.filter((entry) => !known.has(keyOf(entry)))].sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_HANDOFF_LOG); }
  /** Written, then kept in memory; throws when it cannot be written (a hand-off is then refused: the guards must hold). */
  add(entry: HandoffEntry) {
    const checked = entrySchema.parse(entry);
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 }); save(this.folder, FILE, { entries: [...this.file().filter((item) => keyOf(item) !== keyOf(checked)), checked].slice(-MAX_HANDOFF_LOG) });
    this.memory = [...this.memory, checked].slice(-MAX_HANDOFF_LOG);
  }
  /** Changes the entry of the hand-off `match` finds, in memory and in the file. */
  private change(match: (entry: HandoffEntry) => boolean, edit: (entry: HandoffEntry) => HandoffEntry) {
    this.memory = this.memory.map((entry) => match(entry) ? edit(entry) : entry);
    const file = this.file(); if (!file.some(match)) return; save(this.folder, FILE, { entries: file.map((entry) => match(entry) ? edit(entry) : entry) });
  }
  /** The receiver's run a sent hand-off queued (written once the log holds the hand-off). */
  queued(senderRun: string, receiverRun: string) { this.change((entry) => entry.result === 'sent' && entry.runIds[0] === senderRun && entry.runIds.length === 1, (entry) => ({ ...entry, runIds: [entry.runIds[0], receiverRun] })); }
  /** The hand-off that queued a receiver's run, for a catch-up after a quit. */
  byRun(runId: string): HandoffEntry | undefined { return this.entries().find((entry) => entry.result === 'sent' && entry.runIds[1] === runId); }
  /**
   * Why a hand-off from `from` to `to` (with this job) at `step` of `chain` is refused by the guards the log keeps, or
   * null: past 4 steps; the same receiver and job already in this chain (a loop); the sender's 20 in 300 s, after which it
   * waits 600 s from the refusal that started the wait.
   */
  guard(chain: string, step: number, from: string, to: string, job: string): HandoffRefusal | null {
    if (step > MAX_CHAIN_STEPS) return 'chain';
    const entries = this.entries(); const at = this.now().getTime(); const since = (iso: string) => at - Date.parse(iso);
    if (entries.some((entry) => entry.chain === chain && entry.result === 'sent' && entry.to === to && entry.job === job)) return 'loop';
    if (entries.some((entry) => entry.from === from && entry.code === 'rate' && since(entry.at) < HANDOFF_COOLDOWN_MS)) return 'cooldown';
    if (entries.filter((entry) => entry.from === from && entry.result === 'sent' && since(entry.at) < HANDOFF_WINDOW_MS).length >= HANDOFF_BURST) return 'rate';
    return null;
  }
  /**
   * The same for a lead's hand-off from its Team room turn (section 23.4): past the room's rounds; the same receiver and
   * job already in this chain; or the request's jobs all handed out. The sender's 20 in 300 s is not asked: the request's
   * own total bounds it.
   */
  guardRoom(chain: string, step: number, to: string, job: string): HandoffRefusal | null {
    if (step > MAX_ROOM_STEPS) return 'chain';
    const sent = this.entries().filter((entry) => entry.chain === chain && entry.result === 'sent');
    if (sent.some((entry) => entry.to === to && entry.job === job)) return 'loop';
    return sent.length >= MAX_ROOM_JOBS ? 'jobs' : null;
  }
  /** How many jobs a chain has handed out. */
  sent(chain: string): number { return this.entries().filter((entry) => entry.chain === chain && entry.result === 'sent').length; }
  /** A hand-off run queued again (after a quit) under a new id: its entry follows it. */
  moved(runId: string, next: string) { this.change((entry) => entry.result === 'sent' && entry.runIds[1] === runId, (entry) => ({ ...entry, runIds: [entry.runIds[0], next] })); }
  /** Whether this chain was refused before: a refusal is told to the person once per chain. */
  refusedBefore(chain: string): boolean { return this.entries().some((entry) => entry.chain === chain && entry.result === 'refused'); }
}

