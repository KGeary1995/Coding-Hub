import { useEffect, useState } from 'react';
import { Bot, CircleAlert, Pause, X } from 'lucide-react';
import { CONNECTOR_GRANT_MS, type ConnectedAssistant, type ConnectorAccess, type ConnectorAccount, type ConnectorRequest, type ConnectorStatus } from '../../shared/connector';
import { askConnector, useConnector } from '../state/connector-store';
import { ConfirmStep } from './ConfirmStep';
import { SwitchField } from './Switch';

const left = (iso: string, now: number) => { const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; };
const STATES: Record<ConnectorStatus['state'], [string, string]> = { off: ['Off', 'neutral'], connecting: ['Connecting…', 'neutral'], connected: ['Connected', 'success saved'], problem: ['Not connected', 'warning'] };

/** The log in words: a tool, and why a call was not answered. */
const ASKED: Record<string, string> = { list_channels: 'listed the channels', read_channel: 'read', wait_for_channel: 'waited for', list_tasks: 'listed the tasks', send_message: 'message to', start_channel: 'start', stop_channel: 'stop', open_channel: 'open a channel', add_task: 'add a task', check_request: 'looked at its request' };
/** What came of a request, step by step. */
const CAME: Record<string, string> = { asked: 'asked for', done: 'done', unasked: 'done without asking you', declined: 'you said no', expired: 'nobody answered', withdrawn: 'dropped when paused or disconnected', failed: 'could not be done' };
const REFUSED: Record<string, string> = { BUSY: 'refused: too many requests', CHANNEL: 'refused: no such channel for it', ARGUMENTS: 'refused: not understood', TOOL: 'refused: no such tool', GRANT: 'refused: disconnected', FAILED: 'Trace could not answer', OFF: 'refused: paused', READ_ONLY: 'refused: it may only read there', FULL_ACCESS: 'refused: Full access', WAITING: 'refused: the agent waits for you', STATE: 'refused: running or stopped already', NO_MESSAGES: 'refused: it takes no messages from assistants', AT_SIGN: 'refused: it named a file with @', PROJECT: 'refused: no such project for it', REQUEST: 'refused: no such request', ACCOUNT: 'refused: no such account for it' };

type Project = ConnectorStatus['projects'][number];
/** The computer's projects, and any the assistant still has that are no longer among them, so each can be turned off. */
const projectsFor = (assistant: ConnectedAssistant, projects: Project[]): Project[] => [...projects, ...assistant.projects.filter((directory) => !projects.some((project) => project.directory === directory)).map((directory) => ({ directory, name: directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory, refusal: 'Not among this computer’s projects now. You can still turn it off.' }))];
const until = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
type Asking = 'ask' | 'week' | 'full';
/** What going without asking gives up, said whole before it is turned on (docs/plans/trace-connector.md, section 6). */
const gives = (name: string, project: string, full: boolean, time: string) => full ? `Don’t ask you in ${project} ${time}, agents with Full access included? Those agents run any command without asking. Nothing then stands between what ${name} writes and this computer: a web page or mail that misleads it could have files changed, deleted or sent away.`
  : `Don’t ask you in ${project} ${time}? What ${name} writes then reaches agents unread by you. It reads web pages and mail, which can mislead it, and an agent that may edit files can then be led to run code on this computer. Agents with Full access still ask you.`;
/** One project for one assistant, on one line: Off, Read or Read and control, and whether it asks you first. Asking less is confirmed. */
function ProjectAccess({ assistant, project, busy, act }: { assistant: ConnectedAssistant; project: Project; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const [wanted, setWanted] = useState<Exclude<Asking, 'ask'> | null>(null);
  const access: ConnectorAccess = assistant.control.includes(project.directory) ? 'control' : assistant.projects.includes(project.directory) ? 'read' : 'off'; const unasked = assistant.unasked.find((item) => item.directory === project.directory); const { id, name, alone } = assistant; const { directory } = project;
  const asking: Asking = !unasked ? 'ask' : unasked.full && assistant.full ? 'full' : 'week';
  const choose = (next: Asking) => { if (next === 'ask') act({ action: 'connector-unasked', id, directory, on: false }); else if (next === 'week' && asking === 'full') act({ action: 'connector-unasked', id, directory, on: true, full: false }); else setWanted(next); };
  return <div className="assistant-project">
    <div className="ui-row"><span className="ui-row-main"><strong>{project.name}</strong><small title={directory}>{alone ? access === 'control' ? 'Doesn’t ask you · ' : '' : unasked ? `Doesn’t ask you until ${until(unasked.until)} · ` : ''}{project.refusal ?? directory}</small></span>
      <span className="assistant-choices">{access === 'control' && !alone && <select aria-label={`${project.name}: whether ${name} asks you first`} value={wanted ?? asking} disabled={busy} onChange={(event) => choose(event.target.value as Asking)}>
        <option value="ask">Asks me</option><option value="week">Doesn’t ask for 7 days</option><option value="full" disabled={!assistant.full}>Doesn’t ask, Full access too</option>
      </select>}
      <select aria-label={`${project.name}: what ${name} may do`} value={access} disabled={busy || (Boolean(project.refusal) && access === 'off')} onChange={(event) => { setWanted(null); act({ action: 'connector-project', id, directory, access: event.target.value as ConnectorAccess }); }}>
        <option value="off">Off</option><option value="read" disabled={Boolean(project.refusal)}>Read</option><option value="control" disabled={Boolean(project.refusal)}>Read and control</option>
      </select></span></div>
    {wanted && access === 'control' && !alone && <ConfirmStep question={gives(name, project.name, wanted === 'full', unasked ? `until ${until(unasked.until)}` : 'for 7 days')} action="Don’t ask me" keep="Keep asking" busy={busy} actionClassName={wanted === 'full' ? 'button small danger solid' : 'button small primary'} onConfirm={() => { setWanted(null); act({ action: 'connector-unasked', id, directory, on: true, full: wanted === 'full' }); }} onCancel={() => setWanted(null)} />}
  </div>;
}
/** An assistant's projects: the ones it had when this opened, then the rest folded, so a row never moves while it is changed. */
function ProjectList({ assistant, projects, busy, act }: { assistant: ConnectedAssistant; projects: Project[]; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const [first] = useState(() => new Set(assistant.projects)); const all = projectsFor(assistant, projects); const main = first.size ? all.filter((project) => first.has(project.directory)) : all; const rest = all.filter((project) => !main.includes(project));
  const row = (project: Project) => <ProjectAccess key={project.directory} assistant={assistant} project={project} busy={busy} act={act} />; const on = rest.filter((project) => assistant.projects.includes(project.directory)).length;
  return <>{main.map(row)}{rest.length > 0 && <details className="ui-how"><summary>{rest.length} more {rest.length === 1 ? 'project' : 'projects'}, {on ? `${on} on` : 'off'}</summary><div className="assistant-more">{rest.map(row)}</div></details>}</>;
}
/** What an assistant may do, in one line. */
export function assistantLine({ ended, projects, control, unasked, alone, lastUsed }: ConnectedAssistant): string {
  if (ended) return 'Its 90 days are over: connect it again';
  const count = (n: number) => `${n} ${n === 1 ? 'project' : 'projects'}`; const read = projects.length - control.length;
  return [!projects.length ? 'Sees nothing yet' : [control.length ? `Controls ${count(control.length)}` : '', read ? `${control.length ? 'reads' : 'Reads'} ${control.length ? read : count(read)}` : ''].filter(Boolean).join(', '), alone && control.length ? 'works without you' : unasked.length ? `doesn’t ask you in ${unasked.length === control.length && control.length > 1 ? 'any' : unasked.length}` : control.length ? 'asks you first' : '', lastUsed ? `used ${until(lastUsed)}` : 'not used yet'].filter(Boolean).join(' · ');
}
/** The accounts by the names the person gave them: Work can be a Claude, a Codex and a Gemini sign-in, chosen together. */
const accountGroups = (accounts: ConnectorAccount[]) => [...new Set(accounts.map((account) => account.name))].map((name) => { const own = accounts.filter((account) => account.name === name); return { name, ids: own.map((account) => account.id), agents: [...new Set(own.map((account) => account.agent))].join(', ') }; });
/** Which accounts' agents an assistant is given: every one, or only those chosen. */
function AccountAccess({ assistant, accounts, busy, act }: { assistant: ConnectedAssistant; accounts: ConnectorAccount[]; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const { id, name, accounts: chosen } = assistant; const set = (next: string[] | null) => act({ action: 'connector-accounts', id, accounts: next });
  return <div className="assistant-project">
    <SwitchField checked={chosen !== null} disabled={busy} onChange={(on) => set(on ? accounts.map((account) => account.id) : null)}>Only agents on the accounts I choose</SwitchField>
    <p className="ui-hint">{chosen ? `${name} is not told of agents on any other account, in any project. An account you add later stays off until you choose it here.` : `Off: ${name} is given agents on every account, such as Work and Personal.`}</p>
    {chosen && accountGroups(accounts).map((group) => { const on = group.ids.every((item) => chosen.includes(item)); return <SwitchField key={group.name} checked={on} disabled={busy} onChange={(next) => set(next ? [...new Set([...chosen, ...group.ids])] : chosen.filter((item) => !group.ids.includes(item)))}>{group.name} ({group.agents})</SwitchField>; })}
  </div>;
}

/** “Works without me”: one switch for every project it may control, Full access included, with no end of its own. Turning it on is confirmed; the choices it stands above come back when it goes off. */
function WorksAlone({ assistant, busy, act }: { assistant: ConnectedAssistant; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const [asking, setAsking] = useState(false); const { id, name, alone, added } = assistant; const ends = new Date(Date.parse(added) + CONNECTOR_GRANT_MS).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return <div className="assistant-project">
    <SwitchField checked={alone} disabled={busy} onChange={(on) => { if (on) setAsking(true); else { setAsking(false); act({ action: 'connector-alone', id, on: false }); } }}>Works without me</SwitchField>
    <p className="ui-hint">{alone ? `Wherever it has Read and control, ${name} messages, starts, stops and opens agents without asking you, those with Full access too, until you turn this off or its sign-in ends (${ends}). A web page or mail can mislead it, and nothing stands between that and this computer.` : `For when you are away: ${name} then never waits for your yes in the projects it may control.`}</p>
    {asking && !alone && <ConfirmStep question={`Let ${name} work without you? In every project you let it control, now or later, it messages, starts, stops and opens agents without asking, with no end date. That includes agents with Full access, which run any command. Nothing then stands between what ${name} writes and this computer: a web page or mail that misleads it could have files changed, deleted or sent away.`} action="Work without me" keep="Keep asking me" busy={busy} actionClassName="button small danger solid" onConfirm={() => { setAsking(false); act({ action: 'connector-alone', id, on: true }); }} onCancel={() => setAsking(false)} />}
  </div>;
}

/** One assistant: a line saying what it may do, and under it, when opened, its projects, accounts and Full access. Open at first while it needs you: with nothing chosen yet, or its 90 days over. */
function AssistantRow({ assistant, status, busy, act }: { assistant: ConnectedAssistant; status: ConnectorStatus; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const [open] = useState(!assistant.projects.length || Boolean(assistant.ended)); const { id, name } = assistant;
  return <details className="assistant" open={open} aria-label={name}>
    <summary><strong>{name}</strong><small>{assistantLine(assistant)}</small></summary>
    <div>
      {assistant.ended && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>Its 90 days are over, so it can do nothing. Connect it again to go on.</span></p>}
      {!assistant.projects.length && <p className="ui-hint">It sees nothing yet. Choose its projects:</p>}
      <ProjectList assistant={assistant} projects={status.projects} busy={busy} act={act} />
      <WorksAlone assistant={assistant} busy={busy} act={act} />
      {!assistant.alone && assistant.unasked.length > 0 && <p className="ui-hint">Where it doesn’t ask, what {name} writes reaches agents unread by you, and a web page or mail can mislead it.{assistant.full && assistant.unasked.some((item) => item.full) ? ' With Full access too, nothing stands between that and this computer.' : ' Agents with Full access still ask you.'}</p>}
      {!assistant.alone && <div className="assistant-project"><SwitchField checked={assistant.full} disabled={busy} onChange={(on) => act({ action: 'connector-full', id, on })}>May act on agents with Full access</SwitchField>
        <p className="ui-hint">Such an agent runs any command without asking, so your yes to the message is the only check left.</p></div>}
      <AccountAccess assistant={assistant} accounts={status.accounts} busy={busy} act={act} />
      <div className="ui-actions"><button className="button danger small" aria-label={`Disconnect ${name}`} disabled={busy} onClick={() => act({ action: 'connector-disconnect', id })}><X size={16} />Disconnect</button><small className="ui-hint">{assistant.domain} · connected {new Date(assistant.added).toLocaleDateString()}</small></div>
    </div>
  </details>;
}

/**
 * Settings card for the Trace connector (docs/plans/trace-connector.md): the relay, signing in Claude or ChatGPT, and
 * which projects each may see. It shows only on a computer with the preview file, so its settings are not in the
 * settings search (settings-index.ts) until the connector is released. An assistant is one line with its projects folded
 * under it, and the relay's address and key are folded once they are saved (owner, 2026-12-25).
 */
export function AssistantsCard() {
  const status = useConnector((state) => state.status); const ask = askConnector;
  useEffect(() => { void ask().catch(() => {}); }, []);
  // Its state changes from outside (the relay, an assistant signing in), so it is asked again while it shows.
  const shown = status?.preview === true;
  useEffect(() => { if (!shown) return; const poll = setInterval(() => void ask().catch(() => {}), 2000); return () => clearInterval(poll); }, [shown]);
  return status?.preview ? <AssistantsView status={status} ask={ask} /> : null;
}
export function AssistantsView({ status, ask }: { status: ConnectorStatus; ask: (request: ConnectorRequest) => Promise<unknown> }) {
  const [address, setAddress] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [removing, setRemoving] = useState(false); const [now, setNow] = useState(Date.now());
  const { signIn } = status; const paused = !status.enabled && status.assistants.length > 0; const [label, tone] = paused ? ['Paused', 'warning'] : STATES[status.state];
  useEffect(() => { if (!signIn) return; setNow(Date.now()); const tick = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(tick); }, [signIn?.code]);
  const act = (request: ConnectorRequest, done?: () => void) => { setBusy(true); setError(''); void ask(request).then(done, (e: Error) => setError(e.message)).finally(() => setBusy(false)); };
  const some = status.assistants.length > 0;
  return <article className="storage-card ui-card settings-card" aria-labelledby="assistants-title">
    <div className="ui-card-head"><Bot aria-hidden="true" /><h3 id="assistants-title">Assistants</h3><span className={`ui-badge dot storage-status ${tone}`}>{label}</span>
      {status.enabled ? <div className="ui-card-actions">{!signIn && <button className={`button ${some ? 'secondary' : 'primary'} small`} disabled={busy || status.state !== 'connected'} onClick={() => act({ action: 'connector-sign-in', open: true })}>Connect an assistant</button>}<button className="button secondary small" disabled={busy} onClick={() => act({ action: 'connector-enable', enabled: false })}><Pause size={16} aria-hidden="true" />Pause</button></div>
        : paused && <div className="ui-card-actions"><button className="button primary small" disabled={busy || !status.host} onClick={() => act({ action: 'connector-enable', enabled: true })}>Resume</button></div>}</div>
    {!some && <p>Let Claude or ChatGPT work with the agents in the projects you choose, from their own apps. Everything but reading waits for your yes, here or on your phone.</p>}
    {paused && <p className="ui-hint">Paused: the connection is closed. Assistants stay signed in, and see nothing until you resume.</p>}
    {!status.canEncrypt && <p className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>This computer cannot encrypt the connector’s key, so it cannot be used here.</span></p>}
    {status.canEncrypt && !status.publicKey && <button className="button primary" disabled={busy} onClick={() => act({ action: 'connector-key' })}>Set up the connector</button>}
    {status.widened && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>This version of Trace lets assistants message, start, stop and open agents in projects where you allow it. It stays off until you turn it on.</span></p>}
    {status.problem && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>{status.problem}</span></p>}
    {status.host && !status.enabled && !paused && <button className="button primary" disabled={busy} onClick={() => act({ action: 'connector-enable', enabled: true })}>Connect Trace to the relay</button>}
    {status.enabled && signIn && <div className="phone-pairing" role="group" aria-label="Sign-in code"><div>
      <p>Add the connector in Claude or ChatGPT now, with the address <code>https://{status.host}/mcp</code>, and type this code on the page that opens:</p>
      <p className="phone-code" aria-label="Sign-in code">{signIn.code.replace(/(.{4})/, '$1 ')}</p>
      <p className="ui-hint">Expires in {left(signIn.expiresAt, now)}. Works once. Type it only on a page you opened yourself, and give it to nobody.</p>
      <button className="quiet-button" disabled={busy} onClick={() => act({ action: 'connector-sign-in', open: false })}>Cancel</button>
    </div></div>}
    {status.assistants.map((assistant) => <AssistantRow key={assistant.id} assistant={assistant} status={status} busy={busy} act={act} />)}
    {/* What leaves the computer stays in view (docs/design/midnight, section 7, rule 3); what they can never do is folded once one is connected. */}
    <p className="ui-hint">What they see passes through your own relay at Cloudflare, and goes to Anthropic or OpenAI. Leave out projects with patient, client or other regulated information.</p>
    <div className="settings-folds">
    <details className="ui-how" open={!some}><summary>What they can and cannot do</summary><div>
      <p>In a project you let one read, it reads the agents’ replies and the tasks. Where you allow control, it can also message, start, stop and open agents, and each of those waits for your yes, here or on your phone, unless you turn that off for the project, or let the assistant work without you.</p>
      <p>They can never answer an agent’s own questions, change what an agent may do, or type in a terminal or at a Round Table: messages go to agents in a chat. While an assistant may control a project, agents there reach only channels it may use too.</p>
      <p>The projects you choose are the agents they reach, not what those agents can open: an agent may read files elsewhere on this computer, as far as its permission level lets it. A reply can quote your files; Trace takes out only the keys and passwords it recognizes.</p>
      {status.publicKey && <p>Pause closes the connection at once. Assistants stay signed in, and see nothing until you resume.</p>}
    </div></details>
    {status.log.length > 0 && <details className="ui-how"><summary>What they asked for</summary><div>
      <p>The newest {status.log.length}, kept for 30 days on this computer. What was read is not kept.</p>
      <ul className="connector-log">{status.log.map((entry, index) => <li key={`${entry.at}-${index}`}><time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time> {entry.assistant}: {ASKED[entry.tool] ?? entry.tool}{entry.channel ? ` “${entry.channel}”` : ''}{entry.result === 'ok' ? '' : ` (${CAME[entry.result] ?? REFUSED[entry.result] ?? 'refused'})`}</li>)}</ul>
    </div></details>}
    {status.publicKey && <details className="ui-how" open={!status.host}><summary>Connection details</summary><div>
      <p>The relay is published with this computer’s public key (relay/README.md says how), and then its address is entered here.</p>
      <p>Public key: <code>{status.publicKey}</code></p>
      <span className="link-code"><input aria-label="Relay address" placeholder={status.host ?? 'trace-connector.your-name.workers.dev'} value={address} maxLength={400} spellCheck={false} onChange={(event) => setAddress(event.target.value)} /><button className="button secondary" disabled={busy || !address.trim()} onClick={() => act({ action: 'connector-address', address }, () => setAddress(''))}>Save address</button></span>
      {status.host && <p>The connector’s address for Claude and ChatGPT: <code>https://{status.host}/mcp</code></p>}
      {removing ? <ConfirmStep question="Remove the connector from this computer? Every assistant is disconnected and the key is deleted. The relay itself stays at Cloudflare until you delete it there (npm run remove)." action="Remove" busy={busy} onConfirm={() => act({ action: 'connector-remove' }, () => setRemoving(false))} onCancel={() => setRemoving(false)} /> : <button className="quiet-button" disabled={busy} onClick={() => setRemoving(true)}>Remove the connector</button>}
    </div></details>}
    </div>
    {error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
  </article>;
}
