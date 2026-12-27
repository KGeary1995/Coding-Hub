import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Activity, Brain, CircleAlert, CircleCheck, Cpu, LayoutGrid, MemoryStick, Monitor, TriangleAlert, type LucideIcon } from 'lucide-react';
import { HEALTH_RANGES, type HealthPoint, type HealthRange, type SystemHealth } from '../../../shared/system-health';
import { stopSession } from '../../runtime/use-native-host';
import { workbench } from '../../runtime/workbench';
import { lookOf, useAgentStore } from '../../state/agent-store';
import { channelDirectory } from '../../state/channel-names';
import { useHubStore } from '../../state/hub-store';
import { showNotice } from '../../state/page-notice';
import { openChannel, rowTitle, useSidebar } from '../../state/sidebar';
import { healthRows, healthVerdict, idleRows, otherCpu, otherMemory, size, useHealthLevel, type HealthRow } from '../../state/system-health';
import { useWorkspaceStore } from '../../state/workspace-store';
import { ENGINE_NAME } from '../shell/ChannelRow';
import { ENGINE_ICONS } from '../tile/engine-icons';

const RANGES: { range: HealthRange; label: string }[] = [{ range: 'live', label: '2 minutes' }, { range: 'hour', label: '1 hour' }, { range: 'day', label: '24 hours' }];
const folder = (directory: string | null) => directory?.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
const clock = (at: number, seconds = false) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
const share = (value: number | null) => value === null ? '—' : `${Math.round(value)}%`;
const amount = (value: number | null) => value === null ? '—' : size(value);
const cpuText = (value: number | null) => value === null ? '—' : `${value < 10 ? value : Math.round(value)}%`;

/** One reading over time: a line that stops where nothing was measured, and the value under the pointer. */
function HealthChart({ label, icon: Icon, now, more, points, value, max, say, range, end }: { label: string; icon: LucideIcon; now: string; more: string; points: HealthPoint[]; value: (point: HealthPoint) => number | null; max: number; say: (value: number | null) => string; range: HealthRange; end: number }) {
  const [pointed, setPointed] = useState<number | null>(null); const { ms, gap } = HEALTH_RANGES[range]; const start = end - ms;
  const shown = points.flatMap((point) => { const at = value(point); return at === null || point.at < start ? [] : [{ time: point.at, value: at, x: (point.at - start) / ms * 100, y: 100 - Math.min(1, max > 0 ? at / max : 0) * 100 }]; });
  const runs: (typeof shown)[] = []; for (const point of shown) { const run = runs.at(-1); if (run && point.time - run.at(-1)!.time <= gap) run.push(point); else runs.push([point]); }
  const near = pointed === null || !shown.length ? null : shown.reduce((best, point) => Math.abs(point.x - pointed) < Math.abs(best.x - pointed) ? point : best); const values = shown.map((point) => point.value);
  const text = values.length ? `${label}: now ${now}, between ${say(Math.min(...values))} and ${say(Math.max(...values))} in the last ${RANGES.find((item) => item.range === range)!.label}` : `${label}: not reported`;
  return <article className="ui-card tr-health-card"><header><Icon size={16} aria-hidden="true" /><h3>{label}</h3><strong>{now}</strong></header>
    <div className="tr-health-plot" role="img" aria-label={text} onPointerMove={(event) => { const box = event.currentTarget.getBoundingClientRect(); setPointed((event.clientX - box.left) / box.width * 100); }} onPointerLeave={() => setPointed(null)}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{[0, 50, 100].map((at) => <line key={at} className="grid" x1="0" x2="100" y1={at} y2={at} />)}
        {runs.map((run) => { const line = run.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' '); return <g key={run[0].time}><polygon className="area" points={`${run[0].x.toFixed(2)},100 ${line} ${run.at(-1)!.x.toFixed(2)},100`} /><polyline className="line" points={line} /></g>; })}</svg>
      {near && <><i style={{ left: `${near.x}%` }} /><span className={near.x > 50 ? 'left' : ''} style={{ left: `${near.x}%` }}>{say(near.value)}, {clock(near.time, range === 'live')}</span></>}
    </div><p>{more}</p></article>;
}

const KINDS = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Added agents', shell: 'Terminals', model: 'Local models', trace: 'Trace itself', other: 'Other apps and the system', free: 'Free' } as const;
type Kind = keyof typeof KINDS;
const kindOf = (row: HealthRow): Kind => row.kind === 'channel' ? row.engine ?? 'custom' : row.kind;
/** What fills the memory, one part each, in the same order and colours whatever their sizes. */
function MemoryBar({ health, rows }: { health: SystemHealth; rows: HealthRow[] }) {
  const { used, total } = health.memory; if (used === null || !health.uses.length) return null;
  const sums = new Map<Kind, number>(); for (const row of rows) sums.set(kindOf(row), (sums.get(kindOf(row)) ?? 0) + row.memory);
  sums.set('other', otherMemory(health) ?? 0); sums.set('free', Math.max(0, total - used));
  const parts = (Object.keys(KINDS) as Kind[]).flatMap((kind) => { const mb = sums.get(kind); return mb ? [{ kind, mb }] : []; });
  return <><div className="tr-health-fill" aria-hidden="true">{parts.map(({ kind, mb }) => <i key={kind} className={kind} style={{ flexGrow: mb } as CSSProperties} title={`${KINDS[kind]}: ${size(mb)}`} />)}</div>
    <ul className="tr-health-legend">{parts.map(({ kind, mb }) => <li key={kind}><i className={kind} aria-hidden="true" />{KINDS[kind]} <b>{size(mb)}</b></li>)}</ul></>;
}

/** What the computer is using now and what is using it (mock-up A, docs/design/proposals-system-health-2026-12). Read every 2 s while it is open and in sight. */
export function HealthScreen() {
  const [health, setHealth] = useState<SystemHealth | null>(null); const [error, setError] = useState(''); const [range, setRange] = useState<HealthRange>('live'); const [stopping, setStopping] = useState<string[]>([]);
  useEffect(() => {
    let left = false; let busy = false;
    const read = async () => { if (busy || document.hidden) return; busy = true; try { const next = await workbench<SystemHealth>({ action: 'system-health', range }); if (!left) { setHealth(next); setError(''); useHealthLevel.setState({ level: next.level }); } } catch (failure) { if (!left) setError((failure as Error).message); } finally { busy = false; } };
    void read(); const timer = setInterval(() => void read(), 2000); return () => { left = true; clearInterval(timer); };
  }, [range]);
  const sessions = useWorkspaceStore((state) => state.sessions); const root = useWorkspaceStore((state) => state.rootDirectory); const usage = useHubStore((state) => state.usage); const about = useSidebar((state) => state.about); const agents = useAgentStore((state) => state.agents);
  // The answer to a click on Stop uses the rows of that moment.
  const current = useRef<HealthRow[]>([]); const rows = health ? healthRows(health, sessions, usage) : []; current.current = rows; const idle = idleRows(rows).filter((row) => !stopping.includes(row.id));
  const head = <header className="ui-page-head"><span className="ui-page-icon"><Activity aria-hidden="true" /></span><div><h2>System health</h2><p>What this computer is using right now, and what is using it. Updates every 2 seconds while this page is open.</p></div></header>;
  const alert = error && <p className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></p>;
  if (!health) return <section className="ui-page tr-health">{head}{alert || <p className="control-note" role="status">Measuring…</p>}</section>;

  const { memory, graphics, disk } = health; const verdict = healthVerdict(health, idle); const mine = health.uses.some((use) => use.cpu !== null) ? Math.round(health.uses.reduce((all, use) => all + (use.cpu ?? 0), 0)) : null;
  const agentOf = (row: HealthRow) => { const config = row.session?.config; return config?.engine === 'custom' ? lookOf(agents, config.agentId).name : row.session?.roundTable ? 'Round Table' : ENGINE_NAME[row.engine ?? 'custom']; };
  const nameOf = (row: HealthRow) => row.session ? rowTitle(row.session, about[row.session.id], agentOf(row)) : row.name || agentOf(row);
  const detail = (row: HealthRow) => row.kind === 'trace' ? 'Its window and background work' : row.kind === 'model' ? 'Runs models on this computer' : !row.session ? (row.name ? 'A bot’s chat' : 'Not in this window')
    : [nameOf(row) === agentOf(row) ? '' : agentOf(row), folder(channelDirectory(row.session, root)), row.working ? 'Busy' : row.idleMinutes === null ? 'Ready' : row.idleMinutes < 1 ? 'Replied just now' : `Idle for ${row.idleMinutes < 60 ? `${row.idleMinutes} min` : `${Math.round(row.idleMinutes / 60)} h`}`].filter(Boolean).join(' · ');
  const stop = async (list: HealthRow[]) => {
    const named = list.map((row) => ({ id: row.id, name: nameOf(row) })); setStopping((ids) => [...ids, ...named.map((item) => item.id)]);
    const kept: string[] = []; for (const { id, name } of named) if (!(await stopSession(id).catch(() => false))) kept.push(name);
    setStopping((ids) => ids.filter((id) => !named.some((item) => item.id === id)));
    showNotice(kept.length ? `${kept.map((name) => `“${name}”`).join(', ')} could not be stopped.` : named.length === 1 ? `“${named[0].name}” stopped. Its chat stays.` : `${named.length} channels stopped. Their chats stay.`);
  };
  const Mark = verdict.level === 'fine' ? CircleCheck : TriangleAlert; const chart = { points: health.points, range, end: health.at };
  return <section className="ui-page tr-health">{head}{alert}
    <div className={`ui-card tr-health-verdict ${verdict.level}`}><Mark size={20} aria-hidden="true" /><div role="status"><strong>{verdict.title}</strong><p>{verdict.text}</p></div>
      {health.level === 'low' && idle.length > 0 && <button type="button" className="button primary" onClick={() => void stop(idleRows(current.current))}>{idle.length === 1 ? 'Stop it' : `Stop these ${idle.length}`}</button>}</div>
    <div className="tr-health-head"><h3 className="ui-section-title">Live readings</h3><div className="tr-seg" role="group" aria-label="Time shown">{RANGES.map((item) => <button key={item.range} type="button" aria-pressed={range === item.range} onClick={() => setRange(item.range)}>{item.label}</button>)}</div>
      {range !== 'live' && health.points.length > 0 && health.points[0].at > health.at - HEALTH_RANGES[range].ms * .97 && <small>Since {clock(health.points[0].at)}, when Trace opened</small>}</div>
    <div className="tr-health-charts">
      <HealthChart {...chart} label="Memory (RAM)" icon={MemoryStick} now={amount(memory.used)} more={`of ${size(memory.total)}${memory.swap === null ? '' : memory.swap < 50 ? '. None moved to disk' : `. ${size(memory.swap)} moved to disk${health.level === 'low' ? ', which slows everything' : ''}`}`} value={(point) => point.memory} max={memory.total} say={amount} />
      <HealthChart {...chart} label="Graphics memory (VRAM)" icon={Monitor} now={amount(graphics?.used ?? null)} more={!graphics || graphics.used === null ? 'This computer does not report it' : graphics.shared ? 'Part of the RAM: a Mac has no separate graphics memory' : graphics.total ? `of ${size(graphics.total)}${graphics.name ? ` on ${graphics.name}` : ' on the graphics card'}` : graphics.name ?? 'On the graphics card'} value={(point) => point.vram} max={graphics?.shared || !graphics?.total ? memory.total : graphics.total} say={amount} />
      <HealthChart {...chart} label="Processor" icon={Cpu} now={share(health.cpu)} more={`${health.cores} cores${mine === null ? '' : `. Trace and its channels use ${mine}%`}${health.slowedByHeat ? '. Slowed down by heat' : ''}`} value={(point) => point.cpu} max={100} say={share} />
      <HealthChart {...chart} label="Graphics" icon={Monitor} now={share(graphics?.percent ?? null)} more={!graphics || graphics.percent === null ? 'This computer does not report it' : [graphics.name, graphics.celsius === null ? '' : `${graphics.celsius} °C`].filter(Boolean).join(', ') || 'The graphics chip'} value={(point) => point.gpu} max={100} say={share} />
    </div>
    {disk && <p className="tr-health-disk">Disk: <b>{size(disk.free)}</b> free of {size(disk.total)}</p>}
    <div className="tr-health-head"><h3 className="ui-section-title">What fills the memory</h3><small>Amounts per channel are close, not exact</small></div>
    <MemoryBar health={health} rows={rows} />
    <div className="tr-health-list"><table className="ui-table"><thead><tr><th>What is running</th><th className="num">Memory</th><th className="num">Processor</th><th><span className="tr-sr-only">Stop</span></th></tr></thead><tbody>
      {rows.map((row) => { const Icon = row.kind === 'channel' ? ENGINE_ICONS[row.engine ?? 'custom'] : row.kind === 'model' ? Brain : Activity; const name = nameOf(row); const session = row.session;
        return <tr key={row.id} data-use={row.kind === 'channel' ? row.engine : row.kind}><td><div><span className={`ui-avatar small ${kindOf(row)}`} aria-hidden="true"><Icon size={12} /></span><span>{session ? <button type="button" className="tr-health-name" title="Open this channel" onClick={() => openChannel(session.id)}>{name}</button> : <strong>{name}</strong>}<small>{detail(row)}</small></span></div></td>
          <td className="num">{size(row.memory)}</td><td className="num">{cpuText(row.cpu)}</td><td className="act">{session?.status === 'running' && <button type="button" className="button secondary small" disabled={stopping.includes(row.id)} aria-label={`Stop ${name}`} onClick={() => void stop([row])}>{stopping.includes(row.id) ? 'Stopping' : 'Stop'}</button>}</td></tr>; })}
      <tr data-use="other"><td><div><span className="ui-avatar small other" aria-hidden="true"><LayoutGrid size={12} /></span><span><strong>{health.uses.length ? KINDS.other : 'Everything on this computer'}</strong><small>{health.uses.length ? 'Everything outside Trace' : 'Programs could not be listed'}</small></span></div></td><td className="num">{amount(otherMemory(health))}</td><td className="num">{cpuText(health.uses.length ? otherCpu(health) : health.cpu)}</td><td /></tr>
    </tbody></table></div>
    <div className="tr-health-head"><h3 className="ui-section-title">Trace stopped responding</h3><small>{health.freezes.length ? `${health.freezes.length === 1 ? 'Once' : `${health.freezes.length} times`} today${health.freezes.some((item) => item.low) ? `, ${health.freezes.filter((item) => item.low).length} while memory was short` : ''}` : 'Not today'}</small></div>
    {health.freezes.length > 0 && <ul className="tr-health-freezes">{health.freezes.slice(0, 5).map((item) => <li key={item.at}><time dateTime={item.at}>{clock(Date.parse(item.at), true)}</time>{item.ms === null ? 'Several seconds' : `${(item.ms / 1000).toFixed(1)} seconds`}{item.low ? ', memory was short' : ''}</li>)}</ul>}
  </section>;
}
