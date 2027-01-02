import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { KEPT_THUMBNAIL_DATA, KEPT_THUMBNAIL_MESSAGES, TOOL_RESULT_LIMIT, type ChatBlock, type ChatEvent, type ChatHistoryMessage, type ChatImage } from '../../../shared/chat';
import { nextTaskPrompt, SIGNAL_INSTRUCTION } from '../../../shared/task-signal';
import { withoutInstructions } from '../../../shared/bot-chat';
import path from 'node:path';
import { geminiConversations, openGeminiDatabase } from '../cli/gemini-conversations';
import { fields, text as protobufText } from '../hub/gemini-usage';
import { isCompressed, readRolloutSync } from '../hub/rollouts';

/** The end of a transcript that is read for a resumed conversation's earlier messages. */
const READ_LIMIT = 8 * 1024 * 1024;
/** The most earlier messages shown, and the longest text kept from each. */
const MESSAGES = 200; const TEXT_LIMIT = 20000;

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const text = (value: unknown) => typeof value === 'string' ? value.slice(0, TEXT_LIMIT) : '';
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(record) : [];

/** The last part of a file, from the start of a whole line. */
function tail(file: string): string[] {
  // A Codex rollout it compressed (rollouts.ts) is decompressed whole, and its end taken.
  if (isCompressed(file)) { const bytes = readRolloutSync(file); const lines = bytes.subarray(Math.max(0, bytes.length - READ_LIMIT)).toString('utf8').split('\n'); return bytes.length > READ_LIMIT ? lines.slice(1) : lines; }
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size; const start = Math.max(0, size - READ_LIMIT); const buffer = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buffer, 0, buffer.length, start); const lines = buffer.subarray(0, read).toString('utf8').split('\n');
    return start > 0 ? lines.slice(1) : lines;
  } finally { fs.closeSync(fd); }
}
const parse = (line: string): Json | null => { try { return record(JSON.parse(line)); } catch { return null; } };
/** Makes the thumbnails of a message's images (thumbnails.ts; main.ts passes it), one image per turn of the event loop. */
export type Thumbnailer = (images: ChatImage[]) => Promise<string[]>;
const MEDIA_TYPES = new Set<unknown>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** An image as Claude's transcript keeps it: `{ type: 'image', source: { type: 'base64', media_type, data } }`. */
function claudeImage(block: Json): ChatImage | null {
  const source = record(block.source);
  return source.type === 'base64' && MEDIA_TYPES.has(source.media_type) && typeof source.data === 'string' && source.data ? { mediaType: source.media_type as ChatImage['mediaType'], data: source.data } : null;
}
/** An image as a Codex rollout keeps it: `{ type: 'input_image', image_url: 'data:image/png;base64,…' }` (seen in rollouts of 2026-10). */
function codexImage(part: Json): ChatImage | null {
  const url = typeof part.image_url === 'string' ? part.image_url : ''; const match = /^data:(image\/[a-z]+);base64,/.exec(url.slice(0, 40));
  return match && MEDIA_TYPES.has(match[1]) && url.length > match[0].length ? { mediaType: match[1] as ChatImage['mediaType'], data: url.slice(match[0].length) } : null;
}

/**
 * A resumed conversation's earlier messages, from the CLI's own transcript: what the person wrote (with how many images)
 * and what the agent replied and ran, with the results of its tools. Context the CLI adds itself is left out. Gemini's
 * conversation is a database (geminiHistory), read without its tools' results.
 */
export function chatHistory(engine: 'claude' | 'codex' | 'gemini', file: string): Extract<ChatEvent, { type: 'history' }> {
  if (engine === 'gemini') return { type: 'history', messages: (geminiHistory(file) ?? []).slice(-MESSAGES), results: {} };
  const history = historyOf(engine, tail(file)); return { ...history, messages: history.messages.slice(-MESSAGES) };
}
/**
 * chatHistory with the person's images of its newest messages drawn small (KEPT_THUMBNAIL_MESSAGES, KEPT_THUMBNAIL_DATA in
 * all; the rest are counted), for a resumed chat. They are drawn once the transcript is read, newest first, each image on
 * a turn of its own (thumbnails.ts): up to 60 of them, which held the main process for seconds when drawn at once.
 */
export async function resumedHistory(engine: 'claude' | 'codex' | 'gemini', file: string, thumbnails: Thumbnailer): Promise<Extract<ChatEvent, { type: 'history' }>> {
  if (engine === 'gemini') return chatHistory(engine, file);
  const { history, pictured } = readHistory(engine, tail(file), true);
  // Newest first, within KEPT_THUMBNAIL_DATA; a message whose images could not be drawn keeps its count.
  let data = 0;
  for (const { message, images } of pictured.reverse()) {
    let made: string[] = []; try { made = await thumbnails(images); } catch { made = []; }
    const size = made.reduce((sum, url) => sum + url.length, 0); if (data + size > KEPT_THUMBNAIL_DATA) break;
    data += size; if (made.length) message.thumbnails = made;
  }
  return { ...history, messages: history.messages.slice(-MESSAGES) };
}

/** agy's kinds of step that hold what was said (geminiHistory): the person's input and the agent's turn. */
const GEMINI_INPUT = 14; const GEMINI_TURN = 15;
/**
 * A Gemini conversation's messages, oldest first, from agy's own file (`conversations/<id>.db`, SQLite, opened read only
 * so agy's live files are never changed). Each step is a row of `steps`, in `idx` order, whose `step_payload` is a
 * protobuf message: field 1 the step's kind, then one field for that kind. agy publishes no schema; this was found in
 * agy 1.5.15's files (2026-11-24) and checked with a prompt and reply of known words:
 *   kind 14, the person's input: field 19 → 2 the text as typed; → 3 its parts (→ 1 text, → 2 a slash command's
 *   expansion), read only when 2 is missing (as in steps agy has since compacted); → 9 an image (→ 1 its type, → 2 its bytes).
 *   kind 15, the agent's turn: field 20 → 1 its reply (→ 8 the same again), → 3 its thinking, → 7 each tool it calls
 *   (→ 1 id, → 2 name, → 3 input as JSON).
 * Other kinds are left out: a tool's run and its output (132), messages between agents and agy's reminders (101).
 * A step of another shape is skipped, never guessed at; null when the file cannot be read.
 */
export function geminiHistory(file: string, longest = TEXT_LIMIT): ChatHistoryMessage[] | null {
  let database: DatabaseSync | null = null;
  try {
    database = openGeminiDatabase(file); const messages: ChatHistoryMessage[] = [];
    for (const row of database.prepare('SELECT idx, step_type kind, step_payload payload FROM steps WHERE step_type IN (?, ?) ORDER BY idx').iterate(GEMINI_INPUT, GEMINI_TURN)) {
      if (!(row.payload instanceof Uint8Array)) continue;
      try { const message = geminiStep(Number(row.kind), row.payload, Number(row.idx), longest); if (message) messages.push(message); } catch { /* Bytes that are no message. */ }
    }
    return messages;
  } catch { return null; } finally { try { database?.close(); } catch { /* Not open. */ } }
}
/** The first length-delimited `field` between `start` and `end`, as where its bytes start and how many; null when none. */
function protobufPart(buffer: Uint8Array, start: number, end: number, field: number): [number, number] | null {
  const found: [number, number][] = []; fields(buffer, start, end, (number, wire, value, length) => { if (number === field && wire === 2) found.push([value, length]); });
  return found[0] ?? null;
}
/** One step as a message (geminiHistory); null when it holds nothing said. Each text is cut to `longest` (a character is at most 4 bytes). */
function geminiStep(kind: number, payload: Uint8Array, idx: number, longest: number): ChatHistoryMessage | null {
  const body = protobufPart(payload, 0, payload.length, kind === GEMINI_INPUT ? 19 : 20); if (!body) return null;
  const [start, length] = body; const words = (at: number, size: number) => protobufText(payload, at, Math.min(size, longest * 4)).slice(0, longest);
  if (kind === GEMINI_INPUT) {
    let typed = ''; const parts: string[] = []; let images = 0;
    fields(payload, start, start + length, (field, wire, at, size) => {
      if (wire !== 2) return;
      // Whole, as a bot's instructions ahead of the message may be longer than what is kept.
      if (field === 2 && !typed) typed = protobufText(payload, at, size);
      else if (field === 3) { const part = protobufPart(payload, at, at + size, 1); if (part) parts.push(protobufText(payload, ...part)); }
      else if (field === 9) images++;
    });
    const said = withoutInstructions(typed || parts.join('').trim()).slice(0, longest); return said || images ? { role: 'user', text: said, images } : null;
  }
  let reply = ''; let thinking = ''; const tools: ChatBlock[] = [];
  fields(payload, start, start + length, (field, wire, at, size) => {
    if (wire !== 2) return;
    if (field === 1 && !reply) reply = words(at, size);
    else if (field === 3 && !thinking) thinking = words(at, size);
    else if (field === 7) {
      let id = ''; let name = ''; let input: Json = {};
      fields(payload, at, at + size, (inner, innerWire, from, innerSize) => {
        if (innerWire !== 2) return;
        if (inner === 1) id = protobufText(payload, from, Math.min(innerSize, 200)); else if (inner === 2) name = protobufText(payload, from, Math.min(innerSize, 200));
        else if (inner === 3) { const raw = words(from, innerSize); try { input = record(JSON.parse(raw)); } catch { input = { input: raw }; } }
      });
      if (name) tools.push({ type: 'tool', id, name, input });
    }
  });
  const blocks: ChatBlock[] = [...(thinking ? [{ type: 'thinking' as const, text: thinking }] : []), ...(reply ? [{ type: 'text' as const, text: reply }] : []), ...tools];
  return blocks.length ? { role: 'assistant', messageId: `step-${idx}`, blocks } : null;
}

/** The most a task read goes back through a transcript: far past any one task, short of holding a runaway file. */
const TASK_READ_LIMIT = 256 * 1024 * 1024; const CHUNK = 1024 * 1024;
/** Bytes that start another task's prompt: its send id, or the instruction every task prompt carries. */
const NEXT_SEND = Buffer.from('Task t-'); const INSTRUCTION = Buffer.from(JSON.stringify(SIGNAL_INSTRUCTION).slice(1, -1));
/** Offsets of the lines in `region` that contain any of `needles`, newest first. */
function linesWith(region: Buffer, needles: Buffer[]): number[] {
  const starts = new Set<number>();
  for (const needle of needles) for (let at = region.lastIndexOf(needle); at >= 0; at = at > 0 ? region.lastIndexOf(needle, at - 1) : -1) starts.add(region.lastIndexOf(10, at) + 1);
  return [...starts].sort((a, b) => b - a);
}
/**
 * A task's part of a conversation, for the reply to it: the newest user message that carries `mark` (the task's send
 * mark, "Task <sendId>:"), then the last MESSAGES messages of what followed, up to the next task's prompt, read from at
 * most READ_LIMIT before that point (the task can have run for hours). The transcript is read backwards a piece at a
 * time without holding the process, keeping only where lines of interest start. Tool results are left out (the reply is
 * text). Null when no message carries the mark (or the file cannot be read).
 */
export async function taskHistory(engine: 'claude' | 'codex', file: string, mark: string): Promise<Extract<ChatEvent, { type: 'history' }> | null> {
  // As the mark appears inside a JSON line.
  const raw = Buffer.from(JSON.stringify(mark).slice(1, -1)); let handle: fs.promises.FileHandle;
  try { handle = await fs.promises.open(file, 'r'); } catch { return null; }
  const users = (line: string) => historyOf(engine, [line]).messages.filter((message) => message.role === 'user');
  try {
    const size = (await handle.stat()).size; let position = size;
    // `carry`: the start of the piece read last, up to its first line break (a line that may begin in an earlier piece).
    // Pieces are joined as bytes, so no character is split. `stop`: where the next task's prompt starts, if one was sent.
    let carry = Buffer.alloc(0); let stop = size;
    while (position > 0 && size - position < TASK_READ_LIMIT) {
      const length = Math.min(CHUNK, position); position -= length; const piece = Buffer.alloc(length);
      const { bytesRead } = await handle.read(piece, 0, length, position); const block = Buffer.concat([piece.subarray(0, bytesRead), carry]);
      const cut = position > 0 ? block.indexOf(10) + 1 : 0; if (position > 0 && cut === 0) { carry = block; continue; }
      carry = block.subarray(0, cut); const region = block.subarray(cut); const offset = position + cut;
      for (const start of linesWith(region, [raw, NEXT_SEND, INSTRUCTION])) {
        const end = region.indexOf(10, start); const bytes = region.subarray(start, end < 0 ? region.length : end); const line = bytes.toString('utf8');
        const said = users(line);
        if (bytes.includes(raw) && said.some((message) => message.text.includes(mark))) return { type: 'history', messages: [...said.filter((message) => message.text.includes(mark)).slice(-1), ...await after(handle, offset + start + bytes.length + 1, stop)], results: {} };
        if (said.some((message) => nextTaskPrompt(message.text, mark))) stop = offset + start;
      }
    }
    return null;
  } catch { return null; } finally { await handle.close().catch(() => {}); }
  /** The last MESSAGES messages between `from` and `to`, read from at most READ_LIMIT before `to`, from the start of a whole line. */
  async function after(file: fs.promises.FileHandle, from: number, to: number): Promise<ChatHistoryMessage[]> {
    if (from >= to) return [];
    const start = Math.max(from, to - READ_LIMIT); const buffer = Buffer.alloc(to - start); const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    return historyOf(engine, start > from ? lines.slice(1) : lines).messages.slice(-MESSAGES);
  }
}

/**
 * Also what a search inside past conversations reads (native-search.ts).
 */
export function historyOf(engine: 'claude' | 'codex', lines: string[]): Extract<ChatEvent, { type: 'history' }> { return readHistory(engine, lines, false).history; }
/** `thumbnails`: the newest KEPT_THUMBNAIL_MESSAGES messages with images are kept with their images (`pictured`), to draw. */
function readHistory(engine: 'claude' | 'codex', lines: string[], thumbnails: boolean) {
  const messages: ChatHistoryMessage[] = []; const results: Extract<ChatEvent, { type: 'history' }>['results'] = {};
  /** The newest messages with images, and their images: only these are drawn small, once every line is read. */
  const pictured: { message: Extract<ChatHistoryMessage, { role: 'user' }>; images: ChatImage[] }[] = [];
  const said = (message: Extract<ChatHistoryMessage, { role: 'user' }>, images: ChatImage[]) => {
    messages.push(message); if (!thumbnails || !images.length) return;
    pictured.push({ message, images }); if (pictured.length > KEPT_THUMBNAIL_MESSAGES) pictured.shift();
  };
  if (engine === 'claude') {
    for (const line of lines) {
      const event = parse(line); if (!event || event.isSidechain || event.isMeta) continue;
      const message = record(event.message); const content = message.content;
      if (event.type === 'user') {
        if (typeof content === 'string') { if (!content.startsWith('<')) messages.push({ role: 'user', text: text(content), images: 0 }); continue; }
        const blocks = list(content); let images = 0; const words: string[] = []; const pictures: ChatImage[] = [];
        for (const block of blocks) {
          if (block.type === 'text' && !text(block.text).startsWith('<')) words.push(text(block.text));
          else if (block.type === 'image') { images++; const image = thumbnails && claudeImage(block); if (image) pictures.push(image); }
          else if (block.type === 'tool_result') {
            const output = typeof block.content === 'string' ? block.content : list(block.content).filter((part) => part.type === 'text').map((part) => text(part.text)).join('\n');
            results[text(block.tool_use_id)] = { text: output.slice(0, TOOL_RESULT_LIMIT), isError: block.is_error === true, image: list(block.content).some((part) => part.type === 'image') };
          }
        }
        if (words.length || images) said({ role: 'user', text: words.join('\n'), images }, pictures);
      } else if (event.type === 'assistant') {
        const blocks: ChatBlock[] = list(content).flatMap((block): ChatBlock[] => block.type === 'text' && text(block.text) ? [{ type: 'text', text: text(block.text) }]
          : block.type === 'thinking' && text(block.thinking) ? [{ type: 'thinking', text: text(block.thinking) }]
          : block.type === 'tool_use' ? [{ type: 'tool', id: text(block.id), name: text(block.name), input: record(block.input) }] : []);
        if (!blocks.length) continue;
        // Claude writes one line per block of a message, all with the message's id.
        const id = text(message.id); const last = messages.at(-1);
        if (last?.role === 'assistant' && id && last.messageId === id) last.blocks.push(...blocks); else messages.push({ role: 'assistant', messageId: id, blocks });
      }
    }
  } else {
    for (const line of lines) {
      const event = parse(line); if (!event || event.type !== 'response_item') continue;
      const item = record(event.payload);
      if (item.type === 'message' && (item.role === 'user' || item.role === 'assistant')) {
        const parts = list(item.content); const words = parts.filter((part) => part.type === 'input_text' || part.type === 'output_text').map((part) => text(part.text)).filter((value) => value && !value.startsWith('<'));
        const images = parts.filter((part) => part.type === 'input_image');
        if (item.role === 'user') { if (words.length || images.length) said({ role: 'user', text: words.join('\n'), images: images.length }, thumbnails ? images.flatMap((part) => codexImage(part) ?? []) : []); }
        else if (words.length) messages.push({ role: 'assistant', messageId: text(item.id), blocks: words.map((value) => ({ type: 'text', text: value })) });
      } else if (item.type === 'function_call' || item.type === 'custom_tool_call') {
        let input: Json = {}; try { input = record(JSON.parse(text(item.arguments ?? item.input))); } catch { input = { input: text(item.input ?? item.arguments) }; }
        messages.push({ role: 'assistant', messageId: text(item.call_id), blocks: [{ type: 'tool', id: text(item.call_id), name: text(item.name), input }] });
      } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
        const output = record(item.output); results[text(item.call_id)] = { text: (typeof item.output === 'string' ? item.output : text(output.content)).slice(0, TOOL_RESULT_LIMIT), isError: false, image: false };
      }
    }
  }
  return { history: { type: 'history' as const, messages, results } satisfies Extract<ChatEvent, { type: 'history' }>, pictured };
}

/** One reply of an agent, whole, and every folder its lines were written in; none when the conversation does not say. */
export interface WrittenReply { text: string; folders: string[] }
/**
 * An agent's last `count` replies as they were written, for the Trace connector: never cut, as half a key is not
 * recognized as one, and with where each was written, as a conversation keeps its replies when its channel moves to
 * another folder. Claude Code writes the folder on each line and Codex before each turn; agy names one for the whole
 * conversation.
 */
export function writtenReplies(engine: 'claude' | 'codex' | 'gemini', file: string, count: number): WrittenReply[] {
  if (engine === 'gemini') {
    const id = path.basename(file, '.db').toLowerCase(); let folder: string | null = null; try { folder = geminiConversations(path.dirname(path.dirname(file))).find((item) => item.id === id)?.directory ?? null; } catch { /* Its list cannot be read: not known. */ }
    return (geminiHistory(file, Infinity) ?? []).flatMap((message) => { const said = message.role === 'assistant' ? message.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n').trim() : ''; return said ? [{ text: said, folders: folder ? [folder] : [] }] : []; }).slice(-count);
  }
  const replies: (WrittenReply & { id: string })[] = []; let at: string | null = null; const whole = (value: unknown) => typeof value === 'string' ? value : '';
  let lines: string[]; try { lines = tail(file); } catch { return []; }
  for (const line of lines) {
    const event = parse(line); if (!event) continue; const payload = record(engine === 'claude' ? event.message : event.payload);
    if (engine === 'codex' && (event.type === 'session_meta' || event.type === 'turn_context')) { at = whole(payload.cwd) || null; continue; }
    if (engine === 'claude' ? event.type !== 'assistant' || event.isSidechain || event.isMeta : event.type !== 'response_item' || payload.type !== 'message' || payload.role !== 'assistant') continue;
    const said = list(payload.content).filter((block) => block.type === (engine === 'claude' ? 'text' : 'output_text')).map((block) => whole(block.text)).filter((value) => value && (engine === 'claude' || !value.startsWith('<'))).join('\n'); if (!said.trim()) continue;
    const id = whole(payload.id); const folder = engine === 'claude' ? whole(event.cwd) || null : at; const last = replies.at(-1);
    // Claude writes one line per block of a message; one whose folder is not known makes the whole reply's unknown.
    if (last && id && last.id === id) { last.text += `\n${said}`; last.folders = folder && last.folders.length ? [...new Set([...last.folders, folder])] : []; }
    else { replies.push({ id, text: said, folders: folder ? [folder] : [] }); if (replies.length > count) replies.shift(); }
  }
  return replies.map(({ text: said, folders }) => ({ text: said.trim(), folders }));
}

/** A chat event as plain text for the run's saved output, so chats can be searched and exported like terminals. */
export function chatText(event: ChatEvent): string {
  const lines = (value: string) => value.replace(/\r?\n/g, '\r\n');
  switch (event.type) {
    case 'user': return `\r\n› ${lines(event.text)}${event.images ? ` [${event.images} image${event.images === 1 ? '' : 's'}]` : ''}\r\n`;
    case 'assistant': return event.blocks.map((block) => block.type === 'text' ? `\r\n${lines(block.text)}\r\n` : block.type === 'tool' ? `  ⏺ ${block.name}\r\n` : '').join('');
    case 'notice': return `\r\n${lines(event.text)}\r\n`;
    case 'done': return event.isError && event.error ? `\r\n${lines(event.error)}\r\n` : '';
    default: return '';
  }
}
