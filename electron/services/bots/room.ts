import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_ROOM_MESSAGES, MAX_ROOM_NOTE, MAX_ROOM_TEXT, type RoomMessage } from '../../../shared/bot-room';
import { MAX_JOB_CHARS } from '../../../shared/bot-handoff';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';

/**
 * Each team's Team room log (docs/bots.md, section 22): `bots/rooms/<team id>.json`, Trace's own data written as bots.json
 * is (local-store.ts: a temp file renamed, links refused), named by the team's record id (a UUID, never a path from the
 * window). The newest 500 messages. A file that cannot be read shows as an empty room that says so; the next write keeps
 * it aside (`<id>.unreadable.json`) and starts again with a note, so nothing is lost silently.
 */
const at = z.iso.datetime(); const id = z.uuid();
const base = { id, at };
const messageSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('person'), text: z.string().max(MAX_ROOM_TEXT), ask: z.string().max(MAX_ROOM_TEXT), to: z.array(id).max(50) }).strip(),
  z.object({ ...base, kind: z.literal('handoff'), from: id, fromName: z.string().max(200), to: id, toName: z.string().max(200), note: z.string().max(MAX_JOB_CHARS) }).strip(),
  z.object({ ...base, kind: z.literal('note'), text: z.string().max(MAX_ROOM_NOTE), botId: id.optional() }).strip(),
  z.object({ ...base, kind: z.literal('work'), botId: id, name: z.string().max(200), request: id, runId: id, sessionId: id, marker: z.string().max(200), state: z.enum(['waiting', 'working', 'done', 'failed', 'stopped']),
    routing: z.literal(true).optional(), from: z.object({ botId: id, name: z.string().max(200), note: z.string().max(MAX_JOB_CHARS) }).strip().optional(), text: z.string().max(MAX_ROOM_TEXT).optional(), endedAt: at.optional() }).strip(),
]);
/** Keys a later Trace adds are dropped on read, not a reason to refuse the file. */
const fileSchema = z.object({ messages: z.array(messageSchema).max(MAX_ROOM_MESSAGES) }).strip();
/** Text as a message keeps it: within its kind's limit. */
export const clip = (text: string, limit = MAX_ROOM_TEXT) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
/** A message as `post` takes it: Trace gives its id and time. */
type Unstamped<M> = M extends unknown ? Omit<M, 'id' | 'at'> & { id?: string } : never;
export type NewRoomMessage = Unstamped<RoomMessage>;

export class BotRooms {
  private folder: string;
  constructor(root: string, private now = () => new Date()) { this.folder = path.join(root, 'bots', 'rooms'); }
  private name(teamId: string) { return `${id.parse(teamId)}.json`; }
  /** Whether a room has a log yet (a team that never used its room has none, and gets none from a removal's note). */
  exists(teamId: string): boolean { return fs.existsSync(path.join(this.folder, this.name(teamId))); }
  /** A room's messages, oldest first; none, `unreadable`, when its file cannot be read (it is left as it is). */
  read(teamId: string): { messages: RoomMessage[]; unreadable?: true } {
    const name = this.name(teamId);
    try { return { messages: load(this.folder, name, fileSchema, { messages: [] }).messages as RoomMessage[] }; } catch { return { messages: [], unreadable: true }; }
  }
  /**
   * Writes the newest 500. Over local-store's 4 MB (long answers), the oldest go until it fits. A file that could not be
   * read is moved aside first (an earlier one aside is replaced), and a note says where.
   */
  private write(teamId: string, messages: RoomMessage[]) {
    const name = this.name(teamId); let kept = messages.slice(-MAX_ROOM_MESSAGES);
    if (this.read(teamId).unreadable) {
      const aside = name.replace(/\.json$/, '.unreadable.json'); fs.renameSync(path.join(this.folder, name), path.join(this.folder, aside));
      kept = [{ id: randomUUID(), at: this.now().toISOString(), kind: 'note' as const, text: `Earlier messages in this room could not be read. They were kept aside in bots/rooms/${aside}.` }, ...kept].slice(-MAX_ROOM_MESSAGES);
    }
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    for (;;) {
      try { save(this.folder, name, fileSchema.parse({ messages: kept })); return; }
      catch (error) { if (!(error instanceof HubError && error.code === 'LOCAL_LIMIT') || kept.length <= 1) throw error; kept = kept.slice(Math.ceil(kept.length / 10)); }
    }
  }
  /** Adds messages (each given its id, unless it has one, and the time now); their ids. Throws when the file cannot be written. */
  post(teamId: string, ...added: NewRoomMessage[]): string[] {
    const stamped = added.map((message) => ({ ...message, id: message.id ?? randomUUID(), at: this.now().toISOString() }) as RoomMessage);
    this.write(teamId, [...this.read(teamId).messages, ...stamped]); return stamped.map((message) => message.id);
  }
  /** Changes the message `match` finds (the last such); false when none is there. */
  change(teamId: string, match: (message: RoomMessage) => boolean, edit: (message: RoomMessage) => RoomMessage): boolean {
    const { messages, unreadable } = this.read(teamId); if (unreadable) return false;
    let index = -1; for (let i = messages.length - 1; i >= 0; i--) if (match(messages[i])) { index = i; break; } if (index < 0) return false;
    const next = [...messages]; next[index] = edit(messages[index]); this.write(teamId, next); return true;
  }
  /** A team removed for good: its room goes too (and a log kept aside). Never throws. */
  remove(teamId: string) { for (const name of [this.name(teamId), this.name(teamId).replace(/\.json$/, '.unreadable.json')]) { try { fs.rmSync(path.join(this.folder, name), { force: true }); } catch { /* A stray file is never read. */ } } }
}
