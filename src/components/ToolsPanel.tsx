import { useShallow } from 'zustand/react/shallow';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowUpRight, Cable, ChevronDown, CircleAlert, FileText, Plus, RefreshCw, RotateCcw, Search, Sparkles, Puzzle, Webhook, Cloud, X } from 'lucide-react';
import type { ConfigInventory, HubRequest, ToolCheck, ToolHealth } from '../../shared/hub';
import type { MCPConfig } from '../../shared/types';
import { matchesWords, TOOL_SOURCES, type ToolNote, type ToolOrigin } from '../../shared/tool-sources';
import { channelsOf, useWorkspaceStore } from '../state/workspace-store';
import { hubCall } from '../state/hub-store';
import { channelDirectory } from '../state/channel-names';
import { setToolInventory, useToolSearch } from '../state/tool-search';
import { openSettings, recordChange } from '../state/settings-section';
import { workbench } from '../runtime/workbench';
import { remoteControl } from '../runtime/use-native-host';
import { ENGINE_ICONS } from './tile/engine-icons';
import { Switch } from './Switch';
import { ConfirmStep } from './ConfirmStep';
import { Feedback, useOperation } from './HubPanels';
import { OriginBadge } from './ToolGroups';

type Extension = ConfigInventory['extensions'][number];
type Engine = 'claude' | 'codex' | 'gemini';
type Kind = 'mcp' | Extension['kind'];
/** The agents Trace reads tools for, as the grid's columns. */
const ENGINES: readonly Engine[] = ['claude', 'codex', 'gemini'];
const ENGINE_NAMES: Record<Engine, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
const KINDS: readonly { kind: Kind; title: string; one: string; icon: typeof Cable }[] = [
  { kind: 'mcp', title: 'MCP servers', one: 'MCP server', icon: Cable }, { kind: 'skill', title: 'Skills', one: 'Skill', icon: Sparkles },
  { kind: 'plugin', title: 'Plugins', one: 'Plugin', icon: Puzzle }, { kind: 'memory', title: 'Instructions', one: 'Instructions', icon: FileText }, { kind: 'hook', title: 'Hooks', one: 'Hook', icon: Webhook },
];
const kindInfo = (kind: Kind) => KINDS.find((k) => k.kind === kind)!;
/** A big group shows this many rows until Show more; a filter or search shows all that match. */
const FIRST_ROWS = 8;
/** Columns: the tool, where it comes from, one per agent, and its status. */
const COLUMNS = 3 + ENGINES.length;
/** Which state wins when an agent's copies differ: the one the person needs to act on first. */
const WORST: readonly ToolHealth['state'][] = ['failed', 'signin', 'pending', 'unknown', 'configured', 'ok', 'off'];
const STATUS_WORDS: Record<ToolHealth['state'], [string, string]> = { failed: ['Failed to start', 'danger'], signin: ['Needs sign-in', 'warning'], pending: ['Waiting for approval', 'warning'], unknown: ['Not checked', 'neutral'], configured: ['Configured', 'neutral'], ok: ['Working', 'success'], off: ['Off', 'neutral'] };
/** Trace's own skill has one setting for every agent, so it is shown here, not switched per agent. */
const OWN_SKILL = 'One switch for every agent, in Settings → Agents';
/** A change waiting for channels to start again: what it was, for which agent, and the channels already running then. */
interface Waiting { said: string; engine: Engine; channels: string[] }

/** One agent's copy of a tool: its own on/off (null: the CLI always loads it), where it is saved and its handle for changes. */
interface Cell { id: string; enabled: boolean | null; origin: ToolOrigin; path: string; server?: MCPConfig; extension?: Extension }
/** A tool as the grid shows it: one row, one cell per agent that has it. */
interface Row { key: string; kind: Kind; name: string; meta: string; cells: Partial<Record<Engine, Cell>>; children: Extension[] }

const originOf = (item: { engine: string; origin?: ToolOrigin; scope?: 'user' | 'project'; source?: { scope: 'user' | 'project' } }): ToolOrigin =>
  item.origin ?? (`${item.engine === 'codex' || item.engine === 'gemini' ? item.engine : 'claude'}-${(item.scope ?? item.source?.scope) === 'project' ? 'project' : 'computer'}` as ToolOrigin);
const command = (server: MCPConfig) => server.transport.type === 'stdio' ? [server.transport.command, ...server.transport.args].join(' ') : server.transport.url;
/** Where a new server is saved, said before it is: the person sees which file, and that a project's is shared. */
const SAVED_IN: Record<Engine, Record<'user' | 'project', string>> = { claude: { user: '~/.claude.json', project: '.mcp.json' }, codex: { user: '~/.codex/config.toml', project: '.codex/config.toml' }, gemini: { user: '~/.gemini/config/mcp_config.json', project: '~/.gemini/config/mcp_config.json' } };

/**
 * The grid's rows: servers and top-level skills, plugins, instructions and hooks, one row per kind and name with each
 * agent's copy in its column (a name an agent has twice, from two places, gets a row of its own). A plugin's own skills
 * are listed in its details, so a plugin with 50 skills is one row.
 */
export function toolRows(inventory: ConfigInventory): Row[] {
  const rows: Row[] = []; const at = new Map<string, Row>();
  const place = (kind: Kind, name: string, engine: Engine, cell: Cell, meta: string, children: Extension[] = []) => {
    let key = `${kind}:${name.toLowerCase()}`; let row = at.get(key);
    for (let n = 2; row?.cells[engine]; n++) { key = `${kind}:${name.toLowerCase()}:${n}`; row = at.get(key); }
    if (!row) { row = { key, kind, name, meta, cells: {}, children: [] }; at.set(key, row); rows.push(row); }
    row.cells[engine] = cell; row.children.push(...children); if (!row.meta) row.meta = meta;
  };
  for (const server of inventory.servers) place('mcp', server.name, server.engine as Engine, { id: server.id, enabled: server.enabled, origin: originOf(server), path: server.source.path, server }, command(server));
  for (const extension of inventory.extensions.filter((e) => !e.parent)) {
    const children = inventory.extensions.filter((e) => e.parent === extension.id);
    const meta = extension.kind === 'plugin' && children.length ? `${children.length} ${children.length === 1 ? 'skill' : 'skills'}${extension.description ? ` · ${extension.description}` : ''}` : extension.description ?? extension.note ?? '';
    place(extension.kind, extension.name, extension.engine as Engine, { id: extension.id, enabled: extension.enabled, origin: originOf(extension), path: extension.path, extension }, meta, children);
  }
  return rows;
}
const isOff = (row: Row) => ENGINES.some((e) => row.cells[e]?.enabled === false);
const searchText = (row: Row) => [row.name, row.meta, kindInfo(row.kind).one, ...ENGINES.flatMap((e) => row.cells[e] ? [ENGINE_NAMES[e], TOOL_SOURCES[row.cells[e]!.origin].badge] : []), ...row.children.map((c) => c.name)].join(' ');

type Chip = 'all' | 'off' | Kind | Engine;
const isEngine = (chip: Chip): chip is Engine => (ENGINES as readonly string[]).includes(chip);

/**
 * Settings → Tools (docs/reference.md, Tools; the owner chose option B of docs/design/proposals-tools-2026-12): what each
 * agent loads when a channel starts, as a grid. Tools down the side, grouped by kind; the agents across the top, each cell
 * that agent's own switch, a dash where it does not have the tool, and + to give a server to an agent that lacks it.
 * Choosing a row opens its details beside the grid. Changes apply when a channel next starts, which the bar above says.
 */
export function ToolsPanel() {
  const { rootDirectory, sessions } = useWorkspaceStore(useShallow((s) => ({ rootDirectory: s.rootDirectory, sessions: s.sessions }))); const [directory, setDirectory] = useState(rootDirectory);
  const [inventory, setInventory] = useState<ConfigInventory>({ servers: [], extensions: [], warnings: [] });
  const [load, setLoad] = useState<{ state: 'loading' | 'ready' | 'failed'; error?: string }>({ state: 'loading' });
  const [selected, setSelected] = useState<string | null>(null); const [filter, setFilter] = useState(''); const [chip, setChip] = useState<Chip>('all');
  const [more, setMore] = useState<Set<Kind>>(new Set()); const [adding, setAdding] = useState<AddDraft | null>(null);
  /** What changed since this page opened: channels that started before keep the old setup until they start again. */
  const [waiting, setWaiting] = useState<Waiting[]>([]); const [restarting, setRestarting] = useState(false);
  /** The last Check's answer for this folder; null until Check is pressed. */
  const [check, setCheck] = useState<ToolCheck | null>(null); const [checking, setChecking] = useState(false);
  const op = useOperation();
  const read = () => hubCall<ConfigInventory>({ action: 'inventory', directory, previews: false });
  async function refresh() { const next = await read(); setInventory(next); setToolInventory(next); setLoad({ state: 'ready' }); }
  useEffect(() => { let active = true; setLoad({ state: 'loading' }); setSelected(null); setCheck(null); read().then((value) => { if (active) { setInventory(value); setToolInventory(value); setLoad({ state: 'ready' }); } }).catch((e: Error) => { if (active) setLoad({ state: 'failed', error: e.message }); }); return () => { active = false; }; }, [directory]);

  const rows = useMemo(() => toolRows(inventory), [inventory]);
  const search = useToolSearch((state) => state.query).trim(); const query = filter.trim() || search;
  const shown = rows.filter((row) => (chip === 'all' || (chip === 'off' ? isOff(row) : isEngine(chip) ? Boolean(row.cells[chip]) : row.kind === chip)) && (!query || matchesWords(searchText(row), query)));
  const notes = (inventory.notes ?? []).filter((note) => note.origin !== 'trace');
  const count = (c: Chip) => c === 'all' ? rows.length : c === 'off' ? rows.filter(isOff).length : isEngine(c) ? rows.filter((r) => r.cells[c]).length : rows.filter((r) => r.kind === c).length;
  // Kept by its key across a refresh, so turning a tool off from its details leaves them open.
  const row = rows.find((r) => r.key === selected) ?? null;
  /** Each agent's channels running now, by id: they started before a change made now. */
  const runningFor = (engine: Engine) => channelsOf(sessions).filter((s) => s.config.engine === engine && (s.status === 'running' || s.status === 'starting')).map((s) => s.id);
  const wait = (said: string, engine: Engine) => setWaiting((now) => [...now.filter((w) => w.said.split(' ')[0] !== said.split(' ')[0] || w.engine !== engine), { said, engine, channels: runningFor(engine) }]);
  /** A server's state for one agent: off, not checked yet, what Check heard, or why that agent could not say. */
  const healthOf = (r: Row, e: Engine): ToolHealth | null => {
    const c = r.cells[e]; if (!c?.server) return null; if (c.enabled === false) return { state: 'off', text: 'Off' }; if (checking) return { state: 'unknown', text: 'Checking' };
    if (!check) return { state: 'unknown', text: 'Not checked. Check asks Claude Code and Codex.' }; const answer = check.engines[e];
    if (!answer) return { state: 'configured', text: 'Gemini CLI does not report whether a server works.' }; if (answer.state === 'unavailable') return { state: 'unknown', text: answer.message ?? 'Could not check.' };
    return answer.servers[r.name] ?? { state: 'unknown', text: 'Not reported by the check.' };
  };
  // A check takes up to 90 s: its answer is dropped if Showing changed meanwhile, so it never marks another folder's tools.
  const shownFolder = useRef(directory); shownFolder.current = directory;
  const runCheck = async () => { const asked = directory; setChecking(true); op.setError(''); try { const answer = await hubCall<ToolCheck>({ action: 'tools-check', directory: asked }); if (shownFolder.current === asked) setCheck(answer); } catch (e) { op.setError(e instanceof Error ? e.message : 'The check failed.'); } finally { setChecking(false); } };
  const directories = [...new Set([rootDirectory, ...sessions.map((s) => channelDirectory(s, rootDirectory))].filter((d): d is string => !!d))];

  /** Turns one agent's copy on or off, says so, and lists it with an Undo beside the section. */
  const toggle = (r: Row, engine: Engine, on: boolean) => void op.run(async () => {
    const cell = r.cells[engine]!; const flip = (enabled: boolean): HubRequest => cell.server ? { action: 'toggle-server', id: cell.id, enabled } : { action: 'toggle-extension', id: cell.id, enabled };
    await hubCall(flip(on)); await refresh(); const said = `${r.name} ${on ? 'on' : 'off'} for ${ENGINE_NAMES[engine]}`; wait(said, engine);
    op.setNotice(`Saved: ${said}.`);
    // The handle is read again for the undo: ids are new on every read.
    recordChange(`${r.name} for ${ENGINE_NAMES[engine]}`, on ? 'On' : 'Off', async () => { const now = toolRows(await read()).find((x) => x.key === r.key)?.cells[engine]; if (now) { await hubCall(now.server ? { action: 'toggle-server', id: now.id, enabled: !on } : { action: 'toggle-extension', id: now.id, enabled: !on }); await refresh(); } });
  });
  const remove = (r: Row, engine: Engine) => void op.run(async () => { const cell = r.cells[engine]!; await hubCall({ action: 'remove-server', id: cell.id }); await refresh(); wait(`${r.name} removed from ${ENGINE_NAMES[engine]}`, engine); op.setNotice(`Removed ${r.name} from ${ENGINE_NAMES[engine]}. A backup of ${cell.path} was kept.`); });
  /** + in an agent's column: the server's own command or address, for that agent, ready to add. */
  const giveTo = (r: Row, engine: Engine) => { const from = ENGINES.map((e) => r.cells[e]?.server).find(Boolean)!; setAdding({ text: command(from), name: r.name, engines: [engine], envNames: from.transport.type === 'stdio' ? from.transport.envVariableNames : [] }); };

  const cell = (r: Row, engine: Engine) => {
    const c = r.cells[engine];
    if (c) return c.extension?.setting ? <span className="tools-always" title={OWN_SKILL}>{c.enabled ? 'On' : 'Off'}</span>
      : c.enabled === null ? <span className="tools-always" title={`${ENGINE_NAMES[engine]} always loads it`}>Always</span>
      // Claude Code turns a server on or off per project (config.ts mutate), so with no project it is shown, not switched.
      : c.server && engine === 'claude' && !directory ? <span className="tools-always" title="Claude Code turns servers on or off per project: choose a project in Showing.">{c.enabled ? 'On' : 'Off'}</span>
      : <Switch small checked={c.enabled} busy={op.busy} label={`${r.name} for ${ENGINE_NAMES[engine]}`} onChange={(on) => toggle(r, engine, on)} />;
    // A server an agent lacks can be given to it; anything else is only marked as not set up there.
    const server = r.kind === 'mcp' && ENGINES.some((e) => r.cells[e]?.server);
    return server ? <button type="button" className="tools-give" aria-label={`Add ${r.name} for ${ENGINE_NAMES[engine]}`} title={`Add ${r.name} for ${ENGINE_NAMES[engine]}`} onClick={() => giveTo(r, engine)}><Plus aria-hidden="true" /></button>
      : <span className="tools-none" aria-label={`Not set up for ${ENGINE_NAMES[engine]}`} title={`Not set up for ${ENGINE_NAMES[engine]}`}>–</span>;
  };
  const statusOf = (r: Row) => {
    const heard = ENGINES.flatMap((e) => { const h = healthOf(r, e); return h ? [{ e, h }] : []; }); if (!heard.length) return null;
    const worst = WORST.find((state) => heard.some((x) => x.h.state === state))!; const who = heard.filter((x) => x.h.state === worst); const [word, tone] = STATUS_WORDS[worst];
    const label = worst !== 'unknown' ? word : checking ? 'Checking' : !check ? word : who.every((x) => x.h.text.startsWith('Not reported')) ? 'Not reported' : 'Couldn’t check';
    return <span className={`ui-badge dot ${tone}`} title={heard.map((x) => `${ENGINE_NAMES[x.e]}: ${x.h.text}`).join('\n')}>{label}{who.length < heard.length && worst !== 'ok' ? ` · ${who.map((x) => ENGINE_NAMES[x.e]).join(', ')}` : ''}</span>;
  };
  const from = (r: Row) => { const origins = [...new Set(ENGINES.flatMap((e) => r.cells[e] ? [r.cells[e]!.origin] : []))]; return <>{origins.slice(0, 1).map((o) => <OriginBadge key={o} origin={o} />)}{origins.length > 1 && <span className="ui-hint">+{origins.length - 1}</span>}</>; };
  const gridRow = (r: Row) => { const { icon: Icon, one } = kindInfo(r.kind); const open = selected === r.key;
    return <tr key={r.key} className={`tools-row${open ? ' selected' : ''}${isOff(r) ? ' off' : ''}`} data-setting={r.name} data-help={`${one}: ${r.meta || 'no description'}`} data-applies="When a channel next starts">
      <th scope="row"><button type="button" className="tools-name" aria-expanded={open} aria-controls="tools-details" onClick={() => setSelected(open ? null : r.key)}><span className="tools-kind" title={one}><Icon aria-hidden="true" /></span><span className="tools-main" title={r.meta ? `${r.name}: ${r.meta}` : r.name}><strong>{r.name}</strong>{r.meta && <small className={r.kind === 'mcp' ? 'mono' : undefined}>{r.meta}</small>}</span></button></th>
      <td className="tools-from">{from(r)}</td>{ENGINES.map((e) => <td key={e} className="tools-cell">{cell(r, e)}</td>)}<td className="tools-status">{statusOf(r)}</td></tr>; };
  const section = ({ kind, title, icon: Icon }: (typeof KINDS)[number]) => {
    const items = shown.filter((r) => r.kind === kind); if (!items.length) return null; const all = Boolean(query) || more.has(kind); const visible = all ? items : items.slice(0, FIRST_ROWS);
    return <tbody key={kind}><tr className="tools-section"><th colSpan={COLUMNS} scope="colgroup"><h3><Icon aria-hidden="true" />{title}<span className="ui-count neutral">{items.length}</span></h3></th></tr>
      {visible.map(gridRow)}
      {visible.length < items.length && <tr className="tools-more"><td colSpan={COLUMNS}><button type="button" className="quiet-button small" onClick={() => setMore((now) => new Set([...now, kind]))}><ChevronDown aria-hidden="true" />Show {items.length - visible.length} more</button></td></tr>}</tbody>;
  };
  const accounts = notes.length > 0 && (chip === 'all' || isEngine(chip)) && <tbody><tr className="tools-section"><th colSpan={COLUMNS} scope="colgroup"><h3><Cloud aria-hidden="true" />From your accounts</h3></th></tr>{notes.filter((n) => chip === 'all' || TOOL_SOURCES[n.origin].engine === chip).map((n) => <AccountRow key={n.text} note={n} />)}</tbody>;

  const status = load.state === 'loading' ? <div className="ui-empty" role="status"><RefreshCw className="spin" aria-hidden="true" /><h3>Reading your tools…</h3><p>Looking through Claude Code’s, Codex’s and Gemini CLI’s settings and folders, yours and the project’s.</p></div>
    : load.state === 'failed' ? <div className="ui-empty danger" role="alert"><CircleAlert aria-hidden="true" /><h3>Your tools could not be read</h3><p>{load.error}</p><button type="button" className="button secondary small" onClick={() => void op.run(refresh)}><RefreshCw aria-hidden="true" />Try again</button></div> : null;
  return <section className="feature-panel tools-panel" aria-label="What your agents get">
    <div className="tools-bar">
      <label className="tools-scope"><span>Showing</span><select value={directory ?? ''} onChange={(e) => setDirectory(e.target.value || null)}>{directories.map((d) => <option key={d} value={d} title={d}>{`${d.split(/[\\/]/).filter(Boolean).pop()}: this project and mine`}</option>)}<option value="">Only mine, every project</option></select></label>
      <label className="tools-filter"><Search aria-hidden="true" /><input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tools" aria-label="Filter tools" /></label>
      <div className="tools-bar-actions"><button type="button" className="button secondary" disabled={checking || load.state !== 'ready'} onClick={() => void runCheck()} title="Ask Claude Code and Codex about their servers. Claude Code starts each one to see that it connects."><Activity size={15} aria-hidden="true" />{checking ? 'Checking…' : 'Check'}</button><button type="button" className="button secondary" disabled={op.busy} onClick={() => void op.run(refresh)} title="Read the files again"><RefreshCw size={15} aria-hidden="true" />Refresh</button><button type="button" className="button primary" aria-expanded={Boolean(adding)} onClick={() => setAdding(adding ? null : { text: '', name: '', engines: ['claude'], envNames: [] })}><Plus size={15} aria-hidden="true" />{adding ? 'Close' : 'Add'}</button></div>
    </div>
    <div className="tools-chips" role="group" aria-label="Show">
      {([['all', 'All'], ['mcp', 'MCP servers'], ['skill', 'Skills'], ['plugin', 'Plugins'], ['off', 'Off']] as const).map(([c, label]) => <button key={c} type="button" className="tools-chip" aria-pressed={chip === c} onClick={() => setChip(chip === c && c !== 'all' ? 'all' : c)}>{label}<span>{count(c)}</span></button>)}
      <span className="tools-chip-gap" aria-hidden="true" />
      {ENGINES.map((e) => { const Glyph = ENGINE_ICONS[e]; return <button key={e} type="button" className={`tools-chip agent ${e}`} aria-pressed={chip === e} onClick={() => setChip(chip === e ? 'all' : e)}><Glyph aria-hidden="true" />{ENGINE_NAMES[e]}</button>; })}
    </div>
    {waiting.length > 0 && <WaitingBar waiting={waiting} restarting={restarting} onDone={() => setWaiting([])} onRestart={(ids) => void op.run(async () => {
      // One at a time, as another computer's Restart does (remoteControl: a Round Table's seats with it, and a reason when one does not start).
      setRestarting(true); try {
        const failed: string[] = []; for (const id of ids) { const why = await remoteControl(id, 'restart'); if (why) failed.push(why); }
        if (failed.length) throw new Error(`${failed.length === ids.length ? 'No channel was restarted' : `${ids.length - failed.length} of ${ids.length} channels restarted`}: ${[...new Set(failed)].join(' ')}`);
        setWaiting([]); op.setNotice(`Restarted ${ids.length === 1 ? 'the channel' : `${ids.length} channels`}: they use the new setup.`);
      } finally { setRestarting(false); }
    })} />}
    <Feedback error={op.error} notice={op.notice} />{inventory.warnings.map((w) => <div className="hub-warning" key={w}>{w}</div>)}
    {adding && <AddTool key={`${adding.name}:${adding.engines.join()}`} draft={adding} directory={directory} taken={(engine, name) => rows.some((r) => r.kind === 'mcp' && r.name.toLowerCase() === name.toLowerCase() && Boolean(r.cells[engine]))} onRefresh={refresh} onCancel={() => setAdding(null)} onSaved={async (said, engines) => { setAdding(null); await refresh(); for (const e of engines) wait(said, e); op.setNotice(`Added ${said}.`); }} />}
    {status ?? <div className={`tools-layout${row ? ' inspecting' : ''}`}>
      <div className="tools-grid-wrap">{shown.length || accounts ? <table className="tools-grid"><caption className="tr-sr-only">What each agent loads when a channel starts</caption>
        <thead><tr><th scope="col">Tool</th><th scope="col">From</th>{ENGINES.map((e) => { const Glyph = ENGINE_ICONS[e]; return <th key={e} scope="col" className={`tools-agent ${e}`}><Glyph aria-hidden="true" /><span>{ENGINE_NAMES[e]}</span></th>; })}<th scope="col" className="tools-status">Status</th></tr></thead>
        {KINDS.map(section)}{!rows.length && <tbody><tr className="tools-more"><td colSpan={COLUMNS}><p className="ui-hint">No MCP servers, skills or plugins yet. Add a server, or install a skill or plugin in Claude Code, Codex or Gemini CLI.</p></td></tr></tbody>}{accounts}</table>
        : <div className="ui-empty"><Search aria-hidden="true" /><h3>{rows.length ? 'No tool matches' : 'No tools yet'}</h3><p>{rows.length ? 'Try another word, or show all.' : 'Add an MCP server, or install a skill or plugin in Claude Code, Codex or Gemini CLI.'}</p></div>}
        {check && <p className="ui-hint tools-checked">Checked {new Date(check.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Claude Code starts each server to see that it connects; Codex only says whether it needs a sign-in; Gemini CLI does not say.</p>}</div>
      {row && <ToolDetails row={row} perProject={!directory} busy={op.busy} onToggle={toggle} onRemove={remove} onGive={giveTo} onClose={() => setSelected(null)} />}
    </div>}
  </section>;
}

/** What waits for channels to start again, and the channels that started before it, with a way to restart them (asked first). */
function WaitingBar({ waiting, restarting, onRestart, onDone }: { waiting: Waiting[]; restarting: boolean; onRestart: (ids: string[]) => void; onDone: () => void }) {
  const sessions = useWorkspaceStore((state) => state.sessions); const channels = channelsOf(sessions); const [asking, setAsking] = useState(false);
  const wanted = new Set(waiting.flatMap((w) => w.channels)); const stale = channels.map((s, i) => ({ s, label: `CH${i + 1}` })).filter(({ s }) => wanted.has(s.id) && s.status === 'running');
  const names = stale.map((x) => x.label).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return <div className="tools-waiting" role="status"><RefreshCw aria-hidden="true" /><span><b>{waiting.length === 1 ? '1 change waiting' : `${waiting.length} changes waiting`}</b> · {waiting.map((w) => w.said).join(', ')}. {stale.length ? `${names} started before ${waiting.length === 1 ? 'it' : 'them'} and keep${stale.length === 1 ? 's' : ''} the old setup until ${stale.length === 1 ? 'it starts' : 'they start'} again.` : 'Channels started from now on get it.'}</span>
    {stale.length > 0 && (asking
      ? <ConfirmStep question={`Restart ${names}? Each stops and starts again on its conversation; a reply in progress is cut off.`} action={`Restart ${stale.length === 1 ? names : `${stale.length} channels`}`} actionClassName="button small primary" busy={restarting} onConfirm={() => { setAsking(false); onRestart(stale.map((x) => x.s.id)); }} onCancel={() => setAsking(false)} />
      : <button type="button" className="button primary small" disabled={restarting} onClick={() => setAsking(true)}><RotateCcw aria-hidden="true" />{restarting ? 'Restarting…' : `Restart ${stale.length === 1 ? names : `${stale.length} channels`}`}</button>)}
    <button type="button" className="quiet-button small" onClick={onDone}>{stale.length ? 'Later' : 'Got it'}</button></div>;
}

function AccountRow({ note }: { note: ToolNote }) {
  const engine = TOOL_SOURCES[note.origin].engine;
  return <tr className="tools-row account" data-setting={TOOL_SOURCES[note.origin].title} data-help={note.text}>
    <th scope="row"><span className="tools-name static"><span className="tools-kind"><Cloud aria-hidden="true" /></span><span className="tools-main" title={note.names?.length ? note.names.join(', ') : note.text}><strong>{note.origin === 'claude-account' ? 'Claude.ai' : 'ChatGPT'}</strong><small>{note.names?.length ? note.names.join(', ') : note.text}</small></span></span></th>
    <td className="tools-from">{note.link && <button type="button" className="quiet-button small" onClick={() => void workbench({ action: 'flow-open-link', url: note.link!.url }).catch(() => {})}>{note.link.label}<ArrowUpRight aria-hidden="true" /></button>}</td>
    {ENGINES.map((e) => <td key={e} className="tools-cell">{e === engine ? <span className="tools-always" title="Turned on outside Trace">Account</span> : <span className="tools-none" aria-label={`Not for ${ENGINE_NAMES[e]}`}>–</span>}</td>)}<td />
  </tr>;
}

/** One tool, beside the grid: each agent's copy with its switch and file, the server's command, the file's text, and removal. */
function ToolDetails({ row, perProject, busy, onToggle, onRemove, onGive, onClose }: { row: Row; perProject: boolean; busy: boolean; onToggle: (r: Row, e: Engine, on: boolean) => void; onRemove: (r: Row, e: Engine) => void; onGive: (r: Row, e: Engine) => void; onClose: () => void }) {
  const [removing, setRemoving] = useState<Engine | null>(null); const [preview, setPreview] = useState<{ text: string | null; error?: string } | null>(null);
  const first = ENGINES.map((e) => row.cells[e]).find(Boolean)!; const { one, icon: Icon } = kindInfo(row.kind);
  // The text of a row no longer shown is dropped: a large file read first could otherwise land under the row chosen after it.
  useEffect(() => { let live = true; setRemoving(null); setPreview(null); if (first.extension) { setPreview({ text: null }); void hubCall<string>({ action: 'extension-preview', id: first.id }).then((text) => { if (live) setPreview({ text }); }, (e: Error) => { if (live) setPreview({ text: '', error: e.message }); }); } return () => { live = false; }; }, [row.key, first.id]);
  return <article id="tools-details" className="tools-details" aria-label={`About ${row.name}`}>
    <header><span className="tools-kind"><Icon aria-hidden="true" /></span><div><h3>{row.name}</h3><small>{one}</small></div><button type="button" className="quiet-button small" aria-label="Close details" onClick={onClose}><X aria-hidden="true" /></button></header>
    {first.server && <code className="tools-command">{command(first.server)}</code>}
    {row.meta && !first.server && <p className="ui-hint">{row.meta}</p>}
    <ul className="tools-copies">{ENGINES.map((e) => { const c = row.cells[e]; const Glyph = ENGINE_ICONS[e]; return <li key={e}>
      <span className={`ui-avatar small ${e}`} aria-hidden="true"><Glyph /></span><span className="tools-copy-main"><strong>{ENGINE_NAMES[e]}</strong>{c ? <small><OriginBadge origin={c.origin} /> <code>{c.path}</code></small> : <small>Not set up</small>}</span>
      {c ? (c.extension?.setting ? <span className="tools-always" title={OWN_SKILL}>{c.enabled ? 'On' : 'Off'}</span> : c.enabled === null ? <span className="tools-always">Always</span> : c.server && e === 'claude' && perProject ? <span className="tools-always" title="Claude Code turns servers on or off per project: choose a project in Showing.">{c.enabled ? 'On' : 'Off'}</span> : <Switch small checked={c.enabled} busy={busy} label={`${row.name} for ${ENGINE_NAMES[e]}`} onChange={(on) => onToggle(row, e, on)} />)
        : row.kind === 'mcp' ? <button type="button" className="button secondary small" onClick={() => onGive(row, e)}><Plus aria-hidden="true" />Add</button> : null}
      {c?.server && (removing === e
        ? <ConfirmStep question={`Remove ${row.name} from ${c.path}? ${ENGINE_NAMES[e]} channels stop getting it when they next start. A backup is kept.${c.origin.endsWith('-project') ? ' This file is shared with everyone who opens the project.' : ''}`} action={`Remove ${row.name}`} busy={busy} onConfirm={() => { setRemoving(null); onRemove(row, e); }} onCancel={() => setRemoving(null)} />
        : <button type="button" className="quiet-button small tools-remove" aria-label={`Remove ${row.name} from ${ENGINE_NAMES[e]}`} onClick={() => setRemoving(e)}><X aria-hidden="true" />Remove</button>)}
    </li>; })}</ul>
    {row.kind === 'skill' && typeof row.cells.gemini?.enabled === 'boolean' && !row.cells.gemini.extension?.setting && <p className="ui-hint">Turned off for Gemini CLI, every skill of this name is left out, in every project.</p>}
    {first.server && <p className="ui-hint">{first.server.transport.type === 'stdio' ? `Environment names: ${first.server.transport.envVariableNames.join(', ') || 'none'}` : `Header names: ${first.server.transport.headerSecretNames.join(', ') || 'none'}`}. Values stay in your environment; Trace shows names only.</p>}
    {row.children.length > 0 && <><h4>Its skills</h4><ul className="tools-children">{row.children.map((c) => <li key={c.id}>{c.name}{c.description && <small> · {c.description}</small>}</li>)}</ul></>}
    {first.extension?.setting ? <p className="ui-hint">Trace gives it to every agent as a channel starts, and puts nothing in your own skill folders. One switch turns it on or off for all of them: Let agents watch and listen to videos. <button type="button" className="quiet-button small" onClick={() => openSettings('agents')}>Open Agents</button></p>
    : !first.server && row.kind !== 'plugin' && <p className="ui-hint">To remove it, delete it from <code>{first.path}</code>, or use its agent’s own command.</p>}
    {preview && (preview.text === null ? <p className="ui-hint" role="status">Reading…</p> : preview.error ? <p className="error-message" role="alert">{preview.error}</p> : <pre>{preview.text}</pre>)}
  </article>;
}

/** What Add starts from: a pasted command or address, a name, and the agents to add it for. */
export interface AddDraft { text: string; name: string; engines: Engine[]; envNames: string[] }
/** Splits a pasted command the way a shell would for plain words and quotes ("npx -y @scope/pkg --dir 'a b'"); no expansion. */
export function splitCommand(text: string): string[] {
  const words: string[] = []; let word = ''; let quote: string | null = null; let started = false;
  for (const ch of text.trim()) {
    if (quote) { if (ch === quote) quote = null; else word += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { if (started) { words.push(word); word = ''; started = false; } continue; }
    word += ch; started = true;
  }
  if (started) words.push(word); return words;
}
/** A name for a pasted server: the package's own name without its scope or an "mcp" part, or the address's host. */
export function suggestName(text: string): string {
  const trimmed = text.trim(); if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) { try { const host = new URL(trimmed).hostname.split('.'); return (host.length > 2 ? host[host.length - 2] : host[0]) ?? 'server'; } catch { return 'server'; } }
  // Behind a runner (npx, uvx, node…) the first plain word is the package or script; otherwise the program itself.
  const words = splitCommand(trimmed); const runner = /^(npx|uvx|bunx|pnpx|pnpm|yarn|node|deno|bun|python3?|uv)$/i.test((words[0] ?? '').split(/[\\/]/).pop()!.replace(/\.(exe|cmd)$/i, ''));
  const pkg = (runner ? words.slice(1).find((w) => !w.startsWith('-')) : words[0]) ?? '';
  const [scope, base] = pkg.startsWith('@') && pkg.includes('/') ? [pkg.slice(1, pkg.indexOf('/')), pkg.split('/').pop()!] : ['', pkg.split(/[\\/]/).pop()!];
  const bare = base.replace(/@[^@]*$/, '').replace(/\.(js|mjs|py|exe|cmd)$/i, '');
  const stripped = /^(mcp|server|mcp-server)$/i.test(bare) && scope ? scope : bare.replace(/^(mcp-server|server-mcp|mcp|server)-|-(mcp-server|mcp|server)$/gi, '');
  const name = stripped.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
  return name || 'server';
}

/** What was pasted into Add: a server's command or address, ready to save, or why it cannot be read. */
export type Pasted = { command: string; args: string[]; url?: string; name?: string; envNames: string[]; dropped: number } | { error: string };
/**
 * Reads a pasted server: a command (`npx -y pkg`), an address (`https://…`), a `claude mcp add [flags] <name> <command or
 * address> [args…]` line, or JSON (`{"mcpServers": {"name": {…}}}`, `{"name": {…}}`, or the server's own object). Only
 * names of environment variables and headers are kept: a pasted value is left out and counted, never saved by Trace.
 */
export function readPasted(text: string): Pasted {
  const trimmed = text.trim(); if (!trimmed) return { command: '', args: [], envNames: [], dropped: 0 };
  if (trimmed.startsWith('{')) {
    let value: unknown; try { value = JSON.parse(trimmed); } catch { return { error: 'This JSON could not be read. Check its brackets and quotes.' }; }
    const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
    let entry = object(value); let name: string | undefined;
    if (entry.mcpServers) entry = object(entry.mcpServers);
    if (!('command' in entry) && !('url' in entry) && !('serverUrl' in entry)) { const names = Object.keys(entry); if (names.length !== 1) return { error: names.length ? 'Paste one server at a time.' : 'No server found in this JSON.' }; name = names[0]; entry = object(entry[name]); }
    const env = Object.keys(object(entry.env)); const headers = Object.keys(object(entry.headers)); const url = typeof entry.url === 'string' ? entry.url : typeof entry.serverUrl === 'string' ? entry.serverUrl : undefined;
    if (url) return /^https?:\/\//i.test(url) ? { command: '', args: [], url, ...(name ? { name } : {}), envNames: [], dropped: headers.length } : { error: 'The address must start with http:// or https://.' };
    if (typeof entry.command !== 'string' || !entry.command) return { error: 'This JSON has no command or url.' };
    return { command: entry.command, args: Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : [], ...(name ? { name } : {}), envNames: env, dropped: env.length };
  }
  const words = splitCommand(trimmed);
  if (words[0] === 'claude' && words[1] === 'mcp' && (words[2] === 'add' || words[2] === 'add-json')) {
    if (words[2] === 'add-json') return words[4] ? readPasted(words.slice(4).join(' ')) : { error: 'This add-json line has no JSON.' };
    const rest = words.slice(3); const envNames: string[] = []; let dropped = 0; let http = false; const plain: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const word = rest[i]; if (plain.length >= 2 || word === '--') { plain.push(...rest.slice(word === '--' ? i + 1 : i)); break; }
      if (word === '-e' || word === '--env') { const pair = rest[++i] ?? ''; const key = pair.split('=')[0]; if (key) envNames.push(key); if (pair.includes('=')) dropped++; continue; }
      if (word === '-H' || word === '--header') { i++; dropped++; continue; }
      if (word === '-t' || word === '--transport') { http = /^(http|sse)$/i.test(rest[++i] ?? ''); continue; }
      if (word === '-s' || word === '--scope') { i++; continue; }
      if (word.startsWith('-')) continue; plain.push(word);
    }
    const [name, target, ...args] = plain; if (!name || !target) return { error: 'This claude mcp add line needs a name and a command or address.' };
    return http || /^https?:\/\//i.test(target) ? { command: '', args: [], url: target, name, envNames: [], dropped } : { command: target, args, name, envNames, dropped };
  }
  if (/^https?:\/\//i.test(trimmed)) return { command: '', args: [], url: trimmed, envNames: [], dropped: 0 };
  return { command: words[0] ?? '', args: words.slice(1), envNames: [], dropped: 0 };
}

/**
 * Add a server: one field for a command or an address, then for whom and where it is saved, said before it is. Only me
 * is the default; a project's file is shared with everyone who opens the project, so choosing it says so.
 */
function AddTool({ draft, directory, taken, onRefresh, onCancel, onSaved }: { draft: AddDraft; directory: string | null; taken: (engine: Engine, name: string) => boolean; onRefresh: () => Promise<void>; onCancel: () => void; onSaved: (said: string, engines: Engine[]) => Promise<void> }) {
  const [text, setText] = useState(draft.text); const [name, setName] = useState(draft.name || suggestName(draft.text)); const [named, setNamed] = useState(Boolean(draft.name));
  const [engines, setEngines] = useState<Engine[]>(draft.engines); const [scope, setScope] = useState<'user' | 'project'>('user'); const [env, setEnv] = useState(draft.envNames.join(', '));
  const op = useOperation(); const pasted = useMemo(() => readPasted(text), [text]);
  const project = directory?.split(/[\\/]/).filter(Boolean).pop() ?? 'this project';
  // Gemini CLI keeps its servers for every project, so it gets one for you only, whatever is chosen for the others.
  const where = engines.map((e) => SAVED_IN[e][e === 'gemini' ? 'user' : scope]).filter((f, i, all) => all.indexOf(f) === i).join(', ');
  const save = () => void op.run(async () => {
    if (!engines.length) throw new Error('Choose at least one agent.'); if ('error' in pasted) throw new Error(pasted.error); if (!pasted.url && !pasted.command) throw new Error('Paste the server’s command or address.');
    const names = [...new Set([...pasted.envNames, ...env.split(/[\s,]+/).filter(Boolean)])];
    // Everything that would refuse one agent's copy is said before any is saved, so an Add never saves only some of them.
    const already = engines.filter((e) => taken(e, name.trim())); if (already.length) throw new Error(`${already.map((e) => ENGINE_NAMES[e]).join(' and ')} already ${already.length === 1 ? 'has' : 'have'} a server named ${name.trim()}. Choose another name, or remove that one first.`);
    if (engines.includes('gemini') && names.length) throw new Error('Gemini CLI needs the values of environment variables in its own file. Add this server for Gemini CLI with agy mcp add -e in a terminal, or leave Gemini CLI out.');
    const saved: Engine[] = [];
    try { for (const engine of engines) { await hubCall({ action: 'add-server', directory, engine, scope: engine === 'gemini' ? 'user' : scope, name: name.trim(), command: pasted.command, args: pasted.args, envNames: names, ...(pasted.url ? { url: pasted.url } : {}) }); saved.push(engine); } }
    catch (error) { if (saved.length) { await onRefresh().catch(() => {}); throw new Error(`${error instanceof Error ? error.message : 'It could not be saved.'} It was added for ${saved.map((e) => ENGINE_NAMES[e]).join(' and ')} already.`); } throw error; }
    await onSaved(`${name.trim()} for ${engines.map((e) => ENGINE_NAMES[e]).join(' and ')}`, engines);
  });
  return <form className="tools-add" aria-label="Add an MCP server" onSubmit={(e) => { e.preventDefault(); save(); }} onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
    <label className="ui-field"><span>Paste a command or address</span><input autoFocus className="mono" value={text} onChange={(e) => { setText(e.target.value); const next = readPasted(e.target.value); if (!named) setName('error' in next ? '' : next.name ?? suggestName(next.url || [next.command, ...next.args].join(' '))); if (!('error' in next) && next.envNames.length) setEnv(next.envNames.join(', ')); }} placeholder="npx -y @playwright/mcp   ·   https://example.com/mcp   ·   a claude mcp add line or JSON" spellCheck={false} /></label>
    {'error' in pasted ? text.trim() && <p className="error-message" role="alert">{pasted.error}</p> : (pasted.url || pasted.command) && <dl className="tools-parsed"><dt>Kind</dt><dd>{pasted.url ? 'MCP server at an address' : 'MCP server, run on this computer'}</dd>{pasted.url ? <><dt>Address</dt><dd><code>{pasted.url}</code></dd></> : <><dt>Runs</dt><dd><code>{pasted.command}</code>{pasted.args.length > 0 && <> with <code>{pasted.args.join(' ')}</code></>}</dd></>}{pasted.dropped > 0 && <><dt>Left out</dt><dd>{`${pasted.dropped} value${pasted.dropped === 1 ? '' : 's'} (environment or header): Trace saves names only, and the server reads the values from your environment.`}</dd></>}</dl>}
    <label className="ui-field tools-add-name"><span>Name</span><input required value={name} onChange={(e) => { setName(e.target.value); setNamed(true); }} placeholder="my-server" spellCheck={false} /></label>
    <fieldset className="tools-add-row"><legend>For</legend>{ENGINES.map((e) => { const Glyph = ENGINE_ICONS[e]; return <label key={e} className={`tools-check ${e}`}><input type="checkbox" checked={engines.includes(e)} onChange={(ev) => setEngines((now) => ev.target.checked ? [...now, e] : now.filter((x) => x !== e))} /><Glyph aria-hidden="true" />{ENGINE_NAMES[e]}</label>; })}</fieldset>
    <fieldset className="tools-add-row"><legend>Who gets it</legend><div className="tr-seg" role="group" aria-label="Who gets it"><button type="button" aria-pressed={scope === 'user'} onClick={() => setScope('user')}>Only me</button><button type="button" aria-pressed={scope === 'project'} disabled={!directory} onClick={() => setScope('project')}>{`Everyone who opens ${project}`}</button></div></fieldset>
    <p className="ui-hint">{engines.length ? <>Saved in <code>{where}</code>{scope === 'project' && engines.some((e) => e !== 'gemini') ? `. The project’s file is in ${project}: anyone who clones it gets it.` : ', on this computer only, for every project.'}{scope === 'project' && engines.includes('gemini') ? ' Gemini CLI keeps servers for you only.' : ''}</> : 'Choose at least one agent.'}</p>
    {!('error' in pasted) && !pasted.url && <details className="tools-add-more"><summary>Environment variables</summary><label className="ui-field"><span>Names it needs</span><input value={env} onChange={(e) => setEnv(e.target.value)} placeholder="SERVICE_TOKEN" spellCheck={false} /></label><p className="ui-hint">Names only, separated by commas; the server gets their values from your environment.</p></details>}
    <Feedback error={op.error} notice={op.notice} />
    <div className="ui-actions"><button className="button primary small" disabled={op.busy || !name.trim()}><Plus aria-hidden="true" />{`Add ${name.trim() || 'server'}`}</button><button type="button" className="button secondary small" onClick={onCancel}>Cancel</button></div>
  </form>;
}

