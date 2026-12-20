import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { NativeConversation, NativeResume, NativeSearch } from '../../../shared/workbench';
import type { ClaudeProfiles } from '../cli/claude-profiles';
import { HubError } from '../cli/engine-adapter';
import { directory } from './local-store';
import { geminiConversationFile, geminiConversations } from '../cli/gemini-conversations';
import type { ChatHistoryMessage } from '../../../shared/chat';
import { geminiHistory, historyOf } from '../chat/transcript';
import { findWords, mayContain } from './native-search';
import { readRollout, rolloutHead } from '../hub/rollouts';
import type { HermesConversation } from '../hub/hermes-usage';
/** At most this many conversations are listed, the most recent first. */
const LISTED = 500;
/** Each CLI home (and Claude profile) is searched through at most this many folder entries. */
const VISITED_PER_SOURCE = 20000;
/** A search inside conversations stops at this many that match, skips files larger than `bytes`, and returns what it has after `ms`. */
export const SEARCH_LIMITS = { results: 50, bytes: 20 * 1024 * 1024, ms: 8000 };
interface Source { engine: 'claude' | 'codex' | 'gemini'; root: string; profileId?: string }
interface Candidate { source: Source; file: string; id: string; modified: number }
/** A conversation's file: Claude Code's transcripts, and Codex's rollouts, the older ones compressed (`.jsonl.zst`, rollouts.ts). */
const conversationFile = (source: Source, name: string) => name.endsWith('.jsonl') || (source.engine === 'codex' && name.endsWith('.jsonl.zst'));

export class NativeSessions {
  private sources = new Map<string, string>();
  /** Conversations that are Trace's own side chats (copies of a conversation), left out of the list; main sets it once storage is known. */
  hiddenIds: () => ReadonlySet<string> = () => new Set();
  /** Hermes Agent's sessions (hermes-usage.ts, read only; none unless its agent is turned on here); main sets it. Listed and resumed, not searched: their messages are not read. */
  hermes: () => (HermesConversation & { profileId?: string })[] = () => [];
  /** `hidden`: folders whose conversations are Trace's own (live coaching's reviews), left out of the list. */
  constructor(private profiles: ClaudeProfiles, private hidden: string[] = [], private claudeHome = process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'), private gemini: { list: typeof geminiConversations; file: typeof geminiConversationFile } = { list: geminiConversations, file: geminiConversationFile }) {}
  private roots(): Source[] {
    return [{ engine: 'claude', root: this.claudeHome }, { engine: 'codex', root: process.env.CODEX_HOME ?? path.join(homedir(), '.codex') }, ...this.profiles.all().flatMap((profile) => { const engine = profile.provider ?? 'claude'; return engine === 'claude' || engine === 'codex' ? [{ engine, root: this.profiles.forProvider(engine).directory(profile.id), profileId: profile.id }] : []; })];
  }
  /**
   * Every conversation file in one CLI home, with when it last changed; files are only named and dated here, not read.
   * Each home has its own budget, so a large history in one cannot hide another's.
   */
  private candidates(source: Source, id?: string): Candidate[] {
    const found: Candidate[] = []; let visited = 0;
    const scan = (root: string, depth: number) => {
      if (depth > 6 || visited >= VISITED_PER_SOURCE) return;
      let entries: fs.Dirent[]; try { if (fs.lstatSync(root).isSymbolicLink()) return; entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (++visited > VISITED_PER_SOURCE) break;
        const file = path.join(root, entry.name); if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) { scan(file, depth + 1); continue; }
        if (!entry.isFile() || !conversationFile(source, entry.name) || (id && !entry.name.includes(id))) continue;
        const match = entry.name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0]; if (!match || !z.uuid().safeParse(match).success) continue;
        try { found.push({ source, file, id: match, modified: fs.statSync(file).mtimeMs }); } catch { /* Removed meanwhile. */ }
      }
    };
    for (const folder of source.engine === 'claude' ? ['projects'] : ['sessions', 'archived_sessions']) scan(path.join(source.root, folder), 0);
    return found;
  }
  /** The same as `candidates`, without blocking the app while a large history is walked. */
  private async listed(source: Source): Promise<Candidate[]> {
    const found: Candidate[] = []; let visited = 0;
    const scan = async (root: string, depth: number) => {
      if (depth > 6 || visited >= VISITED_PER_SOURCE) return;
      let entries: fs.Dirent[]; try { if ((await fs.promises.lstat(root)).isSymbolicLink()) return; entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (++visited > VISITED_PER_SOURCE) break;
        const file = path.join(root, entry.name); if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) { await scan(file, depth + 1); continue; }
        if (!entry.isFile() || !conversationFile(source, entry.name)) continue;
        const match = entry.name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0]; if (!match || !z.uuid().safeParse(match).success) continue;
        try { found.push({ source, file, id: match, modified: (await fs.promises.stat(file)).mtimeMs }); } catch { /* Removed meanwhile. */ }
      }
    };
    for (const folder of source.engine === 'claude' ? ['projects'] : ['sessions', 'archived_sessions']) await scan(path.join(source.root, folder), 0);
    return found;
  }
  /** A conversation's details, read from the start of its file; null when the file cannot be read. */
  private async describe({ source, file, id }: Candidate): Promise<NativeConversation | null> {
    try {
      const modified = (await fs.promises.stat(file)).mtime; const text = (await rolloutHead(file, 131072)).toString('utf8');
      let cwd: string | null = null;
      for (const line of text.split('\n').slice(0, 120)) try { const event = JSON.parse(line); const value = source.engine === 'codex' && event.type === 'session_meta' ? event.payload?.cwd : event.cwd; if (typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0')) { cwd = value.slice(0, 4096); break; } } catch {}
      return { key: `${source.engine}:${source.profileId ?? 'default'}:${id}`, id, engine: source.engine, ...(source.profileId ? { profileId: source.profileId } : {}), directory: cwd, title: `${source.engine === 'claude' ? 'Claude' : 'Codex'} · ${cwd ? path.basename(cwd) : 'Conversation'} · ${id.slice(0, 8)}`, modifiedAt: modified.toISOString() };
    } catch { return null; /* Partial or unreadable CLI files are skipped. */ }
  }
  /** The most recent conversations across every CLI home, newest first; read without blocking the app. */
  async list(): Promise<NativeConversation[]> {
    const sources = new Map<string, string>(); const result: NativeConversation[] = [];
    let hidden: ReadonlySet<string> = new Set(); try { hidden = this.hiddenIds(); } catch { /* Listed as they are. */ }
    const candidates = (await Promise.all(this.roots().map((source) => this.listed(source)))).flat().filter((candidate) => !hidden.has(candidate.id));
    // Gemini CLI keeps a list of its conversations (agy's own database), so they are named there, not found as files.
    const profiles = this.profiles.forProvider('gemini');
    const homes: Source[] = [{ engine: 'gemini', root: '' }, ...profiles.list().map((p) => ({ engine: 'gemini' as const, profileId: p.id, root: path.join(profiles.directory(p.id), '.gemini', 'antigravity-cli') }))];
    const all: (Candidate & { directory?: string | null })[] = [...candidates, ...homes.flatMap((source) => this.gemini.list(source.root || undefined).map((item) => ({ source, file: item.file, id: item.id, modified: Number.isFinite(item.modified) ? item.modified : 0, directory: item.directory })))].sort((a, b) => b.modified - a.modified);
    for (const candidate of all) {
      if (result.length >= LISTED) break;
      if (candidate.source.engine === 'gemini') {
        const folder = candidate.directory ?? null; if (folder && this.hidden.some((hidden) => path.resolve(folder).toLowerCase() === path.resolve(hidden).toLowerCase())) continue;
        const profileId = candidate.source.profileId; const key = `gemini:${profileId ?? 'default'}:${candidate.id}`; sources.set(key, candidate.file);
        result.push({ key, ...(profileId ? { profileId } : {}), id: candidate.id, engine: 'gemini', directory: folder, title: `Gemini · ${folder ? path.basename(folder) : 'Conversation'} · ${candidate.id.slice(0, 8)}`, modifiedAt: new Date(candidate.modified).toISOString() });
        continue;
      }
      const key = `${candidate.source.engine}:${candidate.source.profileId ?? 'default'}:${candidate.id}`; if (sources.has(key)) continue;
      const conversation = await this.describe(candidate); if (!conversation || this.hidden.some((folder) => conversation.directory && path.resolve(conversation.directory).toLowerCase() === path.resolve(folder).toLowerCase())) continue;
      sources.set(key, candidate.file); result.push(conversation);
    }
    // Hermes Agent's sessions, by when each last changed, among the rest (its own titles; never its messages).
    let hermes: ReturnType<NativeSessions['hermes']> = []; try { hermes = this.hermes(); } catch { /* None listed. */ }
    for (const item of hermes) { const folder = item.cwd && path.isAbsolute(item.cwd) ? item.cwd : null; result.push({ key: `hermes:${item.profileId ?? 'default'}:${item.id}`, ...(item.profileId ? { profileId: item.profileId } : {}), id: item.id, engine: 'hermes', directory: folder, title: `Hermes · ${item.title || (folder ? path.basename(folder) : 'Conversation')} · ${item.id.replace(/^local-/, '').slice(0, 8)}`, modifiedAt: new Date(item.modified || 0).toISOString() }); }
    result.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)); result.splice(LISTED);
    this.sources = sources;
    return result;
  }
  /** A known conversation's file, found by its id however old it is (not only if it is among the listed ones). */
  source(engine: 'claude' | 'codex' | 'gemini', id: string, profileId?: string): string | undefined {
    if (engine === 'gemini') return this.gemini.file(id, profileId ? path.join(this.profiles.forProvider('gemini').directory(profileId), '.gemini', 'antigravity-cli') : undefined);
    // The last listing usually has it; looking it up again walks the whole history.
    const listed = this.sources.get(`${engine}:${profileId ?? 'default'}:${id}`); if (listed && fs.existsSync(listed)) return listed;
    const home = this.roots().find((source) => source.engine === engine && source.profileId === profileId); if (!home) return undefined;
    return this.candidates(home, id).filter((candidate) => candidate.id === id).sort((a, b) => b.modified - a.modified)[0]?.file;
  }
  /**
   * The listed Claude Code, Codex and Gemini conversations whose messages contain `query` (ignoring case), newest first, with where.
   * Only what the person and the agent wrote is searched, not tool output. Each file is read once, Claude's and Codex's
   * without blocking the app (Gemini's is a small database, read at once), and the search stops at the limits, saying so with `partial`.
   */
  async search(query: string, limits = SEARCH_LIMITS): Promise<NativeSearch> {
    const deadline = Date.now() + limits.ms; const items = await this.list(); const read = new Set<string>(); const results: NativeSearch['results'] = []; let skipped = 0; let partial = false;
    for (const item of items) {
      if (results.length >= limits.results || Date.now() >= deadline) { partial = true; break; }
      const file = this.sources.get(item.key); if (!file || read.has(file) || item.engine === 'hermes') continue; read.add(file);
      let messages: ChatHistoryMessage[];
      try {
        if ((await fs.promises.stat(file)).size > limits.bytes) { skipped++; continue; }
        // Gemini's words are inside protobuf in a database, so there is no raw text to check first with mayContain.
        if (item.engine === 'gemini') { const history = geminiHistory(file); if (!history) continue; messages = history; }
        else {
          // A compressed rollout is held to the same limit once decompressed.
          let raw: string; try { raw = (await readRollout(file, limits.bytes)).toString('utf8'); } catch (error) { if (error instanceof RangeError || (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') { skipped++; continue; } throw error; }
          if (!mayContain(raw, query)) continue; messages = historyOf(item.engine, raw.split('\n')).messages;
        }
      } catch { continue; /* Removed meanwhile. */ }
      const found = findWords(messages, query); if (found.matches) results.push({ ...item, ...found });
    }
    return { query, results, partial, skipped };
  }
  async execute(input: unknown): Promise<NativeConversation[] | NativeResume | NativeSearch> {
    const request = z.discriminatedUnion('action', [z.object({ action: z.literal('native-list') }).strict(), z.object({ action: z.literal('native-resume'), key: z.string().max(200), directory: z.string().max(4096).optional() }).strict(), z.object({ action: z.literal('native-search'), query: z.string().trim().min(2, 'Type at least 2 characters to search inside conversations.').max(200) }).strict()]).parse(input);
    if (request.action === 'native-search') return this.search(request.query);
    const items = await this.list(); if (request.action === 'native-list') return items;
    const conversation = items.find((item) => item.key === request.key); if (!conversation) throw new HubError('NATIVE_SESSION', 'The CLI conversation is no longer available. Refresh the list.');
    const selected = request.directory ?? conversation.directory; if (!selected) throw new HubError('NATIVE_SESSION', 'Choose a project folder for this conversation.');
    return { conversation, directory: directory(selected) };
  }
}
