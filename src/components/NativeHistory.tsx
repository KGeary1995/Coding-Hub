import type { ConversationLabel } from '../../shared/productivity';
import { createElement, useEffect, useMemo, useState } from 'react';
import { History, Pin, Search, SearchX, CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { HelpTip } from './HelpTip';
import { pathTail } from '../../shared/channel-name';
import { ENGINE_ICONS } from './tile/engine-icons';
import type { NativeConversation, NativeResume, NativeSearch, NativeSnippet } from '../../shared/workbench';
import { workbench } from '../runtime/workbench';
import { createSession, arrangeTiles, resumeConfig, RESUMED_TITLE, useWorkspaceStore } from '../state/workspace-store';
import { showAdded } from '../state/sidebar';
import { MAX_CHANNELS } from '../../shared/schemas';
import { HERMES_ID } from '../../shared/hermes';
import { lookOf, useAgentStore } from '../state/agent-store';
const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', hermes: 'Hermes' } as const;
/** The mark of a conversation's agent: Hermes Agent's is a custom agent's (docs/hermes.md). */
const iconOf = (engine: NativeConversation['engine']) => ENGINE_ICONS[engine === 'hermes' ? 'custom' : engine];
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** What a search inside conversations found, in words, saying plainly when it stopped early or left files out. */
export function searchSummary({ query, results, partial, skipped }: NativeSearch): string {
  return [results.length ? `${plural(results.length, 'conversation')} ${results.length === 1 ? 'mentions' : 'mention'} “${query}”, newest first.` : `No conversation${partial ? ' searched so far' : ''} mentions “${query}”.`,
    partial ? 'The search stopped early (it reads for up to 8 seconds and lists up to 50 conversations), so older ones may match too. More specific words narrow it.' : '',
    skipped ? `${plural(skipped, 'file')} over 20 MB ${skipped === 1 ? 'was' : 'were'} not searched.` : ''].filter(Boolean).join(' ');
}
/** Where a conversation mentions the searched words, the words themselves marked. */
export function SearchSnippets({ engine, snippets }: { engine: NativeConversation['engine']; snippets: NativeSnippet[] }) {
  return <ul className="native-history-snippets">{snippets.map((snippet, index) => <li key={index}><span className="native-history-role">{snippet.role === 'user' ? 'You' : AGENT_NAME[engine]}:</span> {snippet.before}<mark>{snippet.match}</mark>{snippet.after}</li>)}</ul>;
}
/** The list as filtered: words in a conversation's name, folder, id or agent, the pinned ones first. */
export function filterConversations(items: NativeConversation[], labelOf: Map<string, ConversationLabel>, search: string) {
  const words = search.toLowerCase();
  return items.filter((item) => `${labelOf.get(item.key)?.name ?? item.title} ${item.directory} ${item.id} ${AGENT_NAME[item.engine]}`.toLowerCase().includes(words)).sort((a, b) => Number(labelOf.get(b.key)?.pinned ?? false) - Number(labelOf.get(a.key)?.pinned ?? false));
}
export function NativeHistory({ onBack }: { onBack: () => void }) {
  const [labels, setLabels] = useState<ConversationLabel[]>([]);
  const [items, setItems] = useState<NativeConversation[]>([]); const [search, setSearch] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(true); /* The list is read on opening, so the page starts out looking, not empty. */
  /** The last search inside conversations; cleared when the words change, which returns to the filtered list. */
  const [found, setFound] = useState<NativeSearch | null>(null); const [searching, setSearching] = useState(false);
  async function searchInside() { setSearching(true); setBusy(true); setError(''); try { setFound(await workbench<NativeSearch>({ action: 'native-search', query: search.trim() })); } catch (e) { setError((e as Error).message); } finally { setSearching(false); setBusy(false); } }
  async function refresh() { setBusy(true); setError(''); try { const [conversations, saved] = await Promise.all([workbench<NativeConversation[]>({ action: 'native-list' }), workbench<ConversationLabel[]>({ action: 'flow-conversations' })]); setItems(conversations); setLabels(saved); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  useEffect(() => { void refresh(); }, []);
  async function resume(item: NativeConversation, chooseDirectory: boolean) {
    setBusy(true); setError(''); try {
      if (useWorkspaceStore.getState().sessions.length >= MAX_CHANNELS) throw new Error('Close an idle channel to make room for a resumed conversation.');
      const directory = chooseDirectory ? await window.codingHub?.pickDirectory() : undefined; if (chooseDirectory && !directory) return;
      const prepared = await workbench<NativeResume>({ action: 'native-resume', key: item.key, ...(directory ? { directory } : {}) });
      // A Hermes session goes on in a Hermes chat (session/load), on the model it was on.
      const session = item.engine === 'hermes' ? createSession('custom', { mode: 'independent', cwd: prepared.directory }, { id: HERMES_ID, name: lookOf(useAgentStore.getState().agents, HERMES_ID).name }) : createSession(item.engine, { mode: 'independent', cwd: prepared.directory });
      session.config = item.engine === 'hermes' ? { engine: 'custom', agentId: HERMES_ID, chat: true, model: '', resumeId: item.id, ...(item.profileId ? { accountProfileId: item.profileId } : {}) } : resumeConfig(item.engine, item.id, item.profileId);
      session.title = labelOf.get(item.key)?.name || (item.engine === 'hermes' ? 'Hermes · resumed' : RESUMED_TITLE[item.engine]);
      const state = useWorkspaceStore.getState(); if (state.sessions.length >= MAX_CHANNELS) throw new Error('The workspace is now full. Close an idle channel.'); const sessions = [...state.sessions, session]; showAdded(() => useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, 'grid'), layoutMode: 'grid' }));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  // The agent's name is searched too ("codex" finds Codex's conversations).
  // Labels by key, read once per change: a find per conversation (several per row, and in the sort) ran on every keystroke over up to 500.
  const labelOf = useMemo(() => new Map(labels.map((label) => [label.key, label])), [labels]);
  const shown: (NativeConversation & Partial<NativeSearch['results'][number]>)[] = useMemo(() => found ? found.results : filterConversations(items, labelOf, search), [found, items, labelOf, search]);
  return <section className="ui-page wide native-history">
    <header className="ui-page-head"><span className="ui-page-icon" aria-hidden="true"><History /></span><div><h1>Saved conversations</h1><p>What Claude Code, Codex, Gemini and Hermes saved on this computer, to pick up again.</p></div>
      <div className="ui-page-actions"><button className="button secondary" disabled={busy} onClick={() => void refresh()}>Refresh</button><button className="button secondary" onClick={onBack}>Back to Session history</button></div></header>
    <div className="native-history-search"><Search aria-hidden="true" /><form className="native-history-query" onSubmit={(event) => { event.preventDefault(); if (search.trim().length >= 2) void searchInside(); }}><input aria-label="Search saved conversations" placeholder="Filter by name, folder or agent" value={search} onChange={(event) => { setSearch(event.target.value); setFound(null); }} />
      <button className="button secondary" disabled={busy || search.trim().length < 2}>{searching ? 'Searching conversations…' : 'Search inside conversations'}</button></form>
      <p className="ui-hint ui-help-line">Search inside reads what you and the agent wrote, not tool output.<HelpTip label="Help: saved conversations" text="Not claude.ai or Claude desktop chats. Trace reads up to 4,000 entries and 500 conversations; a file still being written may be skipped." /></p></div>
    {found && <p role="status" className={`ui-banner ${found.partial || found.skipped ? 'warning' : 'info'} native-history-found`}>{found.partial || found.skipped ? <TriangleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}<span>{searchSummary(found)}</span><button className="quiet-button" onClick={() => setFound(null)}>Show all conversations</button></p>}
    {error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
    <div className="ui-stack">{shown.map((item) => <article className="ui-card" key={item.key}>
      <div className="ui-card-head"><span className={`ui-avatar small ${item.engine}`} aria-hidden="true">{createElement(iconOf(item.engine))}</span><h2>{labelOf.get(item.key)?.pinned && <Pin size={14} className="native-history-pin" aria-label="Pinned" />}{labelOf.get(item.key)?.name ?? item.title}</h2><span className="ui-card-actions native-history-date">{new Date(item.modifiedAt).toLocaleString()}</span></div>
      <code className="native-history-path" title={item.directory ?? undefined}>{item.directory ? pathTail(item.directory, 60) : 'Folder not recorded'}</code><p className="native-history-meta" title={`Conversation ${item.id}`}>{item.profileId ? 'Named account' : 'Your default account'}{item.matches !== undefined ? ` · ${item.matches} match${item.matches === 1 ? '' : 'es'}` : ''}</p>
      {item.snippets && <SearchSnippets engine={item.engine} snippets={item.snippets} />}
      <div className="ui-actions"><button className="button primary" disabled={busy} onClick={() => void resume(item, false)}>Resume in new channel</button><button className="button secondary" disabled={busy} onClick={() => void resume(item, true)}>Choose folder and resume</button></div>
      <ConversationPreferences key={item.key} conversation={item} saved={labelOf.get(item.key)} onSave={(label) => setLabels([...labels.filter((item) => item.key !== label.key), label])} /></article>)}
      {!items.length && <div className="ui-card ui-empty"><History aria-hidden="true" /><h3>{busy ? 'Looking for conversations…' : 'No saved conversations found'}</h3><p>{busy ? 'Reading what your agents saved on this computer.' : 'Conversations appear here once an agent has saved one on this computer.'}</p></div>}
      {items.length > 0 && !found && !shown.length && <div className="ui-card ui-empty"><SearchX aria-hidden="true" /><h3>No conversations match</h3><p>Filter by name, folder or agent, or use Search inside conversations to look through what was said.</p></div>}</div>
  </section>;
}

function ConversationPreferences({conversation,saved,onSave}:{conversation:NativeConversation;saved?:ConversationLabel;onSave:(label:ConversationLabel)=>void}) {
 const [name,setName]=useState(saved?.name??conversation.title);const [pinned,setPinned]=useState(saved?.pinned??false);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 return <details className="native-history-prefs"><summary>Name and pin conversation</summary><form className="ui-actions" onSubmit={(e)=>{e.preventDefault();setBusy(true);void workbench<ConversationLabel>({action:'flow-conversation-save',key:conversation.key,name,pinned}).then(onSave).catch((e)=>setError(e.message)).finally(()=>setBusy(false));}}><input aria-label="Conversation name" value={name} required maxLength={100} onChange={(e)=>setName(e.target.value)}/><label className="update-checkbox"><input type="checkbox" checked={pinned} onChange={(e)=>setPinned(e.target.checked)}/>Pin conversation</label><button className="button secondary" disabled={busy}>Save conversation preferences</button></form>{error&&<p className="error-message">{error}</p>}</details>;
}
