import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_ROOM_MESSAGES, MAX_ROOM_NOTE, MAX_ROOM_TEXT, type RoomMessage } from '../../../shared/bot-room';
import { MAX_JOB_CHARS, MAX_ROOM_STEPS } from '../../../shared/bot-handoff';
import { HubError } from '../cli/engine-adapter';
import { save } from '../workbench/local-store';

/**
 * Each team's Team room log (docs/bots.md, section 23): `bots/rooms/<team id>.json`, Trace's own data written as bots.json
 * is (local-store.ts: a temp file renamed, links refused), named by the team's record id (a UUID, never a path from the
 * window). The newest 500 messages. A file whose contents are not a room's (its JSON or its shape) shows as an empty room
 * that says so; the next write keeps it aside (`<id>.unreadable-<time>.json`, never over an earlier one) and starts again
 * with a note, so nothing is lost silently. A file that could not be read at all just now (in use, no access: a brief
 * EBUSY or EPERM on Windows) is never taken for a damaged one: it is left alone, and the write is refused.
 */
const at = z.iso.datetime(); const id = z.uuid();
const base = { id, at };
const messageSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('person'), text: z.string().max(MAX_ROOM_TEXT), ask: z.string().max(MAX_ROOM_TEXT), to: z.array(id).max(50), inbox: z.string().min(1).max(200).optional(), panelLead: id.optional(), dailyId: id.optional(), evidenceHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional() }).strip(),
  z.object({ ...base, kind: z.literal('handoff'), from: id, fromName: z.string().max(200), to: id, toName: z.string().max(200), note: z.string().max(MAX_JOB_CHARS) }).strip(),
  z.object({ ...base, kind: z.literal('note'), text: z.string().max(MAX_ROOM_NOTE), botId: id.optional() }).strip(),
  z.object({ ...base, kind: z.literal('work'), botId: id, name: z.string().max(200), request: id, runId: id, sessionId: id, marker: z.string().max(200), state: z.enum(['waiting', 'working', 'done', 'failed', 'stopped']),
    routing: z.literal(true).optional(), from: z.object({ botId: id, name: z.string().max(200), note: z.string().max(MAX_JOB_CHARS) }).strip().optional(),
    chain: z.object({ chain: z.string().regex(/^[0-9a-f]{8}$/), step: z.number().int().min(0).max(MAX_ROOM_STEPS + 1) }).strip().optional(), text: z.string().max(MAX_ROOM_TEXT).optional(), endedAt: at.optional(), review: id.optional() }).strip(),
]);
/** Keys a later Trace adds are dropped on read, not a reason to refuse the file. */
const fileSchema = z.object({ messages: z.array(messageSchema).max(MAX_ROOM_MESSAGES) }).strip();
/** Text as a message keeps it: within its kind's limit. */
export const clip = (text: string, limit = MAX_ROOM_TEXT) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
/** A message as `post` takes it: Trace gives its id and time. */
type Unstamped<M> = M extends unknown ? Omit<M, 'id' | 'at'> & { id?: string } : never;
export type NewRoomMessage = Unstamped<RoomMessage>;
/** A room's file as one read found it: its messages, or `damaged` (there, read, and not a room's log). */
interface Opened { messages: RoomMessage[]; damaged: boolean }
/** local-store's limit for one file. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const lastIndex = <T>(items: readonly T[], match: (item: T) => boolean) => { for (let i = items.length - 1; i >= 0; i--) if (match(items[i])) return i; return -1; };
const refusal = () => new HubError('ROOM_FILE', 'The team room’s messages could not be read just now, so nothing was changed. Try again in a moment.');

export class BotRooms {
  private folder: string;
  constructor(root: string, private now = () => new Date()) { this.folder = path.join(root, 'bots', 'rooms'); }
  private name(teamId: string) { return `${id.parse(teamId)}.json`; }
  /** Whether a room has a log yet (a team that never used its room has none, and gets none from a removal's note). */
  exists(teamId: string): boolean { return fs.existsSync(path.join(this.folder, this.name(teamId))); }
  /**
   * One read of a room's file. No file: no messages. `damaged` only when the file was read and its JSON or its shape is
   * not a room's. Anything else (it could not be opened or read, it is a link, not a file, or over 4 MB, which Trace never
   * wrote) throws ROOM_FILE: nothing is known of what it holds, so it is not to be moved or replaced.
   */
  private open(teamId: string): Opened {
    const file = path.join(this.folder, this.name(teamId)); let text: string;
    try {
      const found = fs.lstatSync(file, { throwIfNoEntry: false }); if (!found) return { messages: [], damaged: false };
      if (found.isSymbolicLink() || !found.isFile() || found.size > MAX_FILE_BYTES) throw refusal();
      text = fs.readFileSync(file, 'utf8');
    } catch { throw refusal(); }
    try { return { messages: fileSchema.parse(JSON.parse(text)).messages as RoomMessage[], damaged: false }; } catch { return { messages: [], damaged: true }; }
  }
  /** A room's messages, oldest first; none, `unreadable`, when its file cannot be read now or is not a room's log (it is left as it is). Never throws for a team id. */
  read(teamId: string): { messages: RoomMessage[]; unreadable?: true } {
    this.name(teamId);
    try { const { messages, damaged } = this.open(teamId); return damaged ? { messages: [], unreadable: true } : { messages }; } catch { return { messages: [], unreadable: true }; }
  }
  /** A name no file in the folder has: `<id>.unreadable-<time>.json`, numbered when that time is taken (an earlier file aside is never replaced). */
  private asideName(teamId: string): string {
    const stem = `${id.parse(teamId)}.unreadable-${this.now().toISOString().replace(/[:.]/g, '-')}`;
    for (let n = 1; ; n++) { const name = `${stem}${n > 1 ? `-${n}` : ''}.json`; if (!fs.existsSync(path.join(this.folder, name))) return name; }
  }
  /**
   * Writes the newest 500. Over local-store's 4 MB (long answers), the oldest go until it fits. `damaged` (as `open` found
   * the file): it is moved aside first, under a name of its own, and a note says where; if it cannot be moved, nothing is written.
   */
  private write(teamId: string, messages: RoomMessage[], damaged: boolean) {
    const name = this.name(teamId); let kept = messages.slice(-MAX_ROOM_MESSAGES);
    if (damaged) {
      const aside = this.asideName(teamId);
      try { fs.renameSync(path.join(this.folder, name), path.join(this.folder, aside)); } catch { throw refusal(); }
      kept = [{ id: randomUUID(), at: this.now().toISOString(), kind: 'note' as const, text: `Earlier messages in this room could not be read. They were kept aside in bots/rooms/${aside}.` }, ...kept].slice(-MAX_ROOM_MESSAGES);
    }
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    for (;;) {
      try { save(this.folder, name, fileSchema.parse({ messages: kept })); return; }
      catch (error) { if (!(error instanceof HubError && error.code === 'LOCAL_LIMIT') || kept.length <= 1) throw error; kept = kept.slice(Math.ceil(kept.length / 10)); }
    }
  }
  private stamp(message: NewRoomMessage): RoomMessage { return { ...message, id: message.id ?? randomUUID(), at: this.now().toISOString() } as RoomMessage; }
  /** Adds messages (each given its id, unless it has one, and the time now); their ids. Throws when the file cannot be read now (ROOM_FILE) or written. */
  post(teamId: string, ...added: NewRoomMessage[]): string[] {
    const stamped = added.map((message) => this.stamp(message)); const { messages, damaged } = this.open(teamId);
    this.write(teamId, [...messages, ...stamped], damaged); return stamped.map((message) => message.id);
  }
  /** Changes the message `match` finds (the last such); false when none is there (a damaged file has none, and is not touched). Throws as `post` does. */
  change(teamId: string, match: (message: RoomMessage) => boolean, edit: (message: RoomMessage) => RoomMessage): boolean {
    const { messages, damaged } = this.open(teamId); if (damaged) return false;
    const index = lastIndex(messages, match); if (index < 0) return false;
    const next = [...messages]; next[index] = edit(messages[index]); this.write(teamId, next, false); return true;
  }
  /**
   * Changes the message `match` finds (the last such), or adds `make()` when the room has none: decided from ONE read, so a
   * read that fails is never taken for "not there" (the message would then be added a second time). Throws as `post` does.
   */
  put(teamId: string, match: (message: RoomMessage) => boolean, edit: (message: RoomMessage) => RoomMessage, make: () => NewRoomMessage | undefined) {
    const { messages, damaged } = this.open(teamId); const index = lastIndex(messages, match);
    if (index >= 0) { const next = [...messages]; next[index] = edit(messages[index]); this.write(teamId, next, false); return; }
    const made = make(); if (made) this.write(teamId, [...messages, this.stamp(made)], damaged);
  }
  /** A team removed for good: its room goes too (and every log kept aside). Never throws. */
  remove(teamId: string) {
    const stem = this.name(teamId).replace(/\.json$/, ''); let names: string[] = []; try { names = fs.readdirSync(this.folder); } catch { /* No folder: no room. */ }
    for (const name of names.filter((item) => item === `${stem}.json` || item.startsWith(`${stem}.unreadable`) && item.endsWith('.json'))) { try { fs.rmSync(path.join(this.folder, name), { force: true }); } catch { /* A stray file is never read. */ } }
  }
}
