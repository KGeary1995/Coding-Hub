import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ConnectorLogEntry } from '../../../shared/connector';

export const LOG_FILE = 'connector-log.jsonl';
const DAY = 24 * 60 * 60_000; const KEEP_MS = 30 * DAY; const KEEP = 5000;
const entrySchema = z.object({ at: z.iso.datetime(), assistant: z.string().max(253), tool: z.string().max(100), channel: z.string().max(200).nullable(), result: z.string().max(40) }).strict() satisfies z.ZodType<ConnectorLogEntry>;

/**
 * What the assistants asked for: when, who, which tool and channel, and what came of it, never the text. One line a call,
 * added to the file as it happens; the newest 5000 of the last 30 days are kept. On this computer only.
 */
export class ConnectorLog {
  private entries: ConnectorLogEntry[] = []; private file: string;
  constructor(root: string) {
    this.file = path.join(root, LOG_FILE); let lines: string[] = []; try { if (fs.lstatSync(this.file).isFile()) lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean); } catch { /* None yet. */ }
    // A line cut off by a crash is left out; the others count.
    this.entries = lines.flatMap((line) => { try { return [entrySchema.parse(JSON.parse(line))]; } catch { return []; } });
    if (this.trim() || this.entries.length !== lines.length) this.rewrite();
  }
  add(entry: Omit<ConnectorLogEntry, 'at'>) {
    const made = { at: new Date().toISOString(), ...entry }; this.entries.push(made);
    // A tenth over, or a day past its time, before the file is written again, so a full log does not do that at every call.
    if (this.entries.length > KEEP * 1.1 || Date.parse(this.entries[0].at) < Date.now() - KEEP_MS - DAY) { this.trim(); this.rewrite(); return; }
    // Never through a link; a log that cannot be written is still shown until Trace closes.
    try { const handle = fs.openSync(this.file, fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0), 0o600); try { fs.writeSync(handle, JSON.stringify(made) + '\n'); } finally { fs.closeSync(handle); } } catch { /* As above. */ }
  }
  /** The newest `count`, newest first. */
  recent(count: number) { const since = Date.now() - KEEP_MS; return this.entries.slice(-count).filter((entry) => Date.parse(entry.at) > since).reverse(); }
  private trim() { const before = this.entries.length; const since = Date.now() - KEEP_MS; this.entries = this.entries.filter((entry) => Date.parse(entry.at) > since).slice(-KEEP); return this.entries.length !== before; }
  private rewrite() {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, this.entries.map((entry) => JSON.stringify(entry) + '\n').join(''), { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, this.file); } catch { try { fs.unlinkSync(temporary); } catch { /* Not made. */ } }
  }
}
