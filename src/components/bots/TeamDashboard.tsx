import { useEffect, useRef, useState } from 'react';
import { Activity, X } from 'lucide-react';
import type { BotTeam } from '../../../shared/bot-teams';
import type { GoalOptions, TeamOpsRequest, TeamOpsView } from '../../../shared/team-ops';
import { workbench } from '../../runtime/workbench';

const tabs = ['Objective', 'Team queue', 'Activity', 'Performance & updates'] as const;
const initial: GoalOptions = { objective: '', edits: false, draft: false, accounts: [], maxCalls: 80, maxJobs: 16, maxTokens: 500000 };
const when = (at: string | number) => new Date(at).toLocaleTimeString();
const number = (n: number) => n.toLocaleString();

export function TeamDashboard({ directory, team }: { directory: string; team: BotTeam }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  const [tab, select] = useState<typeof tabs[number]>('Objective');
  const [data, update] = useState<TeamOpsView>();
  const [options, set] = useState(initial);
  const [error, report] = useState('');
  const [busy, wait] = useState(false);
  const [creating, create] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const job = data?.goal;
  const who = (id: string) => team.bots.find(b => b.id === id)?.name ?? 'Former member';
  async function send(req: TeamOpsRequest) {
    const change = req.action !== 'bot-ops';
    if (pending.current && !change) return;
    const seq = ++generation.current;
    pending.current = true;
    if (change) { wait(true); report(''); }
    try {
      const result = await workbench<TeamOpsView>(req);
      if (seq !== generation.current) return;
      update(result);
      if (req.action === 'bot-ops-start') { set(initial); create(false); }
    } catch (e) { report(e instanceof Error ? e.message : 'Could not open the team.'); }
    finally { if (seq === generation.current) { pending.current = false; wait(false); } }
  }
  useEffect(() => {
    if (!open) return;
    const dialog = modal.current!;
    dialog.showModal();
    const read = () => void send({ action: 'bot-ops', directory });
    read(); const timer = setInterval(read, 4500);
    return () => { clearInterval(timer); dialog.close(); };
  }, [open, directory]);
  const control = (command: 'pause' | 'resume' | 'cancel') => job && void send({ action: 'bot-ops-control', directory, id: job.id, command });
  const done = job?.jobs.filter(j => j.state === 'done').length ?? 0;
  const active = job && job.state !== 'done' && job.state !== 'cancelled';
  return <>
    <button type="button" className="button secondary" aria-haspopup="dialog" onClick={() => { report(''); show(true); }}><Activity aria-hidden="true" />Dashboard</button>
    {open && <dialog className="team-ops" ref={modal} aria-label="Team dashboard" onCancel={() => show(false)}>
      <header><div><strong>{team.name}</strong><small>{team.bots.length} members · Led by {who(team.lead!)}</small></div>
        <button className="button secondary" type="button" aria-label="Close dashboard" onClick={() => show(false)}><X /></button></header>
      <nav aria-label="Dashboard sections">{tabs.map(t => <button type="button" key={t} aria-pressed={t === tab} onClick={() => select(t)}>{t}{t === 'Team queue' && !!data?.queue.length && ' (' + data.queue.length + ')'}</button>)}</nav>
      <section>
        {error && <p role="alert" className="ui-banner warning">{error} <button type="button" className="button secondary" onClick={() => report('')}>Dismiss</button></p>}
        {!data && !error && <p role="status">Reading team activity…</p>}
        {data && tab === 'Objective' && (job && (!creating || active) ? <>
          <div className="ops-row"><strong>{job.state} · {done}/{job.jobs.length} jobs done</strong>
            {active ? <><button className="button secondary" disabled={busy} onClick={() => control(job.state === 'running' ? 'pause' : 'resume')}>{job.state === 'running' ? 'Pause' : 'Resume'}</button>
              <button className="button secondary" disabled={busy} onClick={() => { if (window.confirm('Cancel this objective? Worktrees and drafts will remain.')) control('cancel'); }}>Cancel objective</button></> :
              <button className="button primary" onClick={() => create(true)}>New objective</button>}</div>
          <p>{job.options.objective}</p>
          <progress max={job.jobs.length || 1} value={done} aria-label="Jobs completed" />
          <small>Batch {job.batch} · {job.calls}/{job.options.maxCalls} calls · {number(job.tokens)}/{number(job.options.maxTokens)} tokens · {job.options.draft ? 'Drafts on ' + job.origin : job.options.edits ? 'Isolated edits' : 'Read only'}</small>
          <p role="status">{job.status}</p>
          {job.jobs.map((j, i) => <details key={i}><summary>{i + 1}. {j.title} · {j.state} · {j.worker ? who(j.worker) : j.candidates.map(who).join(' or ')}{j.after.length > 0 && ' · After ' + j.after.join(', ')}</summary>
            <p>{j.assignment}</p><small>{j.tries} attempts · {j.steps} review steps</small>
            {j.reason && <p>{j.reason}</p>}{j.result && <p>{j.result}</p>}
            {j.tree && <small>{j.tree.branch}<br/>{j.tree.directory}</small>}{j.link && <p>{j.link}</p>}</details>)}
        </> : <form onSubmit={e => { e.preventDefault(); void send({ action: 'bot-ops-start', directory, options }); }}>
          <strong>New objective</strong>
          <p>{who(team.lead!)} will plan batches and review each project operation. Trace saves progress on this computer and continues after restart.</p>
          <textarea aria-label="Objective" placeholder="What should the team deliver?" required minLength={3} maxLength={3000} value={options.objective} onChange={e => set({ ...options, objective: e.target.value })}/>
          <div className="ops-row">{([['maxJobs', 'Jobs', 1, 64], ['maxCalls', 'CLI calls', 4, 300], ['maxTokens', 'Tokens', 10000, 5000000]] as const).map(([key, title, min, max]) =>
            <label key={key}>{title}<input type="number" required min={min} max={max} value={options[key] || ''} onChange={e => set({ ...options, [key]: Number(e.target.value) })}/></label>)}</div>
          <small>Limits apply between calls. Concurrent calls may finish above the token limit. Normal daily bot limits still apply.</small>
          <label><input type="checkbox" checked={options.edits} onChange={e => set({ ...options, edits: e.target.checked, draft: false })}/> Allow reviewed source edits in separate worktrees</label>
          {options.edits && <label><input type="checkbox" checked={options.draft} onChange={e => set({ ...options, draft: e.target.checked })}/> Push new branches and open draft PRs. Merges require you.</label>}
          {!!data.accounts.length && <details><summary>Fallback accounts · {options.accounts.length} selected</summary>
            <p>Only on quota limits. Approved accounts can receive project context from any participating bot on that provider.</p>
            {data.accounts.map(a => <label key={a.id}><input type="checkbox" checked={options.accounts.includes(a.id)} onChange={e => set({ ...options, accounts: e.target.checked ? [...options.accounts, a.id] : options.accounts.filter(id => id !== a.id) })}/>{a.name} · {a.provider}</label>)}</details>}
          <div className="ops-row"><button type="submit" className="button primary" disabled={busy || team.paused || options.objective.trim().length < 3}>Review and start</button>
            {job && <button type="button" className="button secondary" onClick={() => create(false)}>Back</button>}</div>
        </form>)}
        {data && tab === 'Team queue' && <>
          <strong>Team room requests</strong>
          {!data.queue.length && <p>No open requests in the room.</p>}
          {data.queue.map((q, i) => <article key={i}><small>{q.name} · {q.state} · {when(q.at)}</small>{q.job}</article>)}
          <strong>Objective assignments</strong>
          {!active && <p>No active objective.</p>}
          {active && job.jobs.filter(j => j.state !== 'done').map((j, i) => <article key={i}><small>{j.worker ? who(j.worker) : j.candidates.map(who).join(' or ')} · {j.state}</small>{j.title} {j.reason}</article>)}
        </>}
        {data && tab === 'Activity' && (job ? [...job.log].reverse().map((l, i) => <article key={i}><small>{when(l.at)}{l.job && ' · Job ' + l.job}</small>{l.message}</article>) : <p>Lead decisions appear here when an objective starts.</p>)}
        {data && tab === 'Performance & updates' && <>
          <strong>Restart impact</strong>
          {data.holds.map(h => <p key={h}>{h}</p>)}
          <table><thead><tr>{['Process', 'CPU', 'RAM', 'Tokens', 'On update'].map(t => <th key={t}>{t}</th>)}</tr></thead>
            <tbody>{data.resources.map((r, i) => <tr key={i}><td>{r.name}<small>{r.status}</small></td><td>{r.cpu == null ? '—' : r.cpu + '%'}</td><td>{r.memory == null ? '—' : r.memory + ' MB'}</td><td>{r.tokens == null ? '—' : number(r.tokens)}</td><td>{r.update ?? 'Reopens with Trace'}</td></tr>)}</tbody></table>
          <small>Approximate process usage. A dash means no sample. The installer checks again before restarting.</small>
          <h3>Recent freezes</h3>{!data.stalls.length && <p>No recent stalls recorded.</p>}
          {data.stalls.map((s, i) => <article key={i}>{new Date(s.time).toLocaleString()} · {s.event}</article>)}
        </>}
      </section>
    </dialog>}
  </>;
}
