import { useEffect, useState } from 'react';
import { Bot, CircleAlert, Pause, X } from 'lucide-react';
import type { ConnectedAssistant, ConnectorAccess, ConnectorAccount, ConnectorRequest, ConnectorStatus } from '../../shared/connector';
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
/** One project for one assistant: Off, Read or Read and control, and for a week at a time without asking. */
function ProjectAccess({ assistant, project, busy, act }: { assistant: ConnectedAssistant; project: Project; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const access: ConnectorAccess = assistant.control.includes(project.directory) ? 'control' : assistant.projects.includes(project.directory) ? 'read' : 'off'; const unasked = assistant.unasked.find((item) => item.directory === project.directory); const { id } = assistant; const { directory } = project;
  return <div className="assistant-project">
    <label className="ui-row"><span className="ui-row-main"><strong>{project.name}</strong><small>{project.refusal ?? directory}</small></span>
      <select aria-label={`${project.name}: what ${assistant.name} may do`} value={access} disabled={busy || (Boolean(project.refusal) && access === 'off')} onChange={(event) => act({ action: 'connector-project', id, directory, access: event.target.value as ConnectorAccess })}>
        <option value="off">Off</option><option value="read" disabled={Boolean(project.refusal)}>Read</option><option value="control" disabled={Boolean(project.refusal)}>Read and control</option>
      </select></label>
    {access === 'control' && <><SwitchField checked={Boolean(unasked)} disabled={busy} onChange={(on) => act({ action: 'connector-unasked', id, directory, on })}>Don’t ask me in {project.name} for 7 days</SwitchField>
      <p className="ui-hint">{unasked ? `Until ${new Date(unasked.until).toLocaleString()}. ` : ''}What {assistant.name} writes then reaches agents unread by you. It reads web pages and mail, which can mislead it. An agent that may edit files can then be led to run code on this computer.{!(unasked?.full && assistant.full) && ' Agents with Full access still ask you.'}</p>
      {unasked && assistant.full && <><SwitchField checked={unasked.full} disabled={busy} onChange={(full) => act({ action: 'connector-unasked', id, directory, on: true, full })}>Don’t ask me for agents with Full access in {project.name} either</SwitchField>
        <p className="ui-hint">Those agents run any command without asking. With this on, nothing stands between what {assistant.name} writes and this computer: a web page or mail that misleads it could have files changed, deleted or sent away. It ends with the 7 days.</p></>}</>}
  </div>;
}
/** The accounts by the names the person gave them: Work can be a Claude, a Codex and a Gemini sign-in, chosen together. */
const accountGroups = (accounts: ConnectorAccount[]) => [...new Set(accounts.map((account) => account.name))].map((name) => { const own = accounts.filter((account) => account.name === name); return { name, ids: own.map((account) => account.id), agents: [...new Set(own.map((account) => account.agent))].join(', ') }; });
/** Which accounts' agents an assistant is given: every one, or only those chosen. */
function AccountAccess({ assistant, accounts, busy, act }: { assistant: ConnectedAssistant; accounts: ConnectorAccount[]; busy: boolean; act: (request: ConnectorRequest) => void }) {
  const { id, name, accounts: chosen } = assistant; const set = (next: string[] | null) => act({ action: 'connector-accounts', id, accounts: next });
  return <div className="assistant-project">
    <SwitchField checked={chosen !== null} disabled={busy} onChange={(on) => set(on ? accounts.map((account) => account.id) : null)}>Only agents on the accounts I choose</SwitchField>
    <p className="ui-hint">{chosen ? `${name} is not told of agents on any other account, in any project. An account you add later stays off until you choose it here.` : `${name} is given agents on every account, such as Work and Personal, in the projects above.`}</p>
    {chosen && accountGroups(accounts).map((group) => { const on = group.ids.every((item) => chosen.includes(item)); return <SwitchField key={group.name} checked={on} disabled={busy} onChange={(next) => set(next ? [...new Set([...chosen, ...group.ids])] : chosen.filter((item) => !group.ids.includes(item)))}>{group.name} ({group.agents})</SwitchField>; })}
  </div>;
}

/**
 * Settings card for the Trace connector (docs/plans/trace-connector.md): the relay, signing in Claude or ChatGPT, and
 * which projects each may see. It shows only on a computer with the preview file, so its settings are not in the
 * settings search (settings-index.ts) until the connector is released.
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
  return <article className="storage-card ui-card settings-card" aria-labelledby="assistants-title">
    <div className="ui-card-head"><Bot aria-hidden="true" /><h3 id="assistants-title">Assistants</h3><span className={`ui-badge dot storage-status ${tone}`}>{label}</span></div>
    <p>Let Claude or ChatGPT work with the agents in the projects you choose, from their own apps: read their replies and tasks, and, where you allow control, message, start, stop and open agents. Each of those waits for your yes, here or on your phone.</p>
    <p className="ui-hint">They can never answer an agent’s own questions, change what an agent may do, or type in a terminal or at a Round Table: messages go to agents in a chat. The projects you choose are the agents they reach, not what those agents can open: an agent may read files elsewhere on this computer, as far as its permission level lets it. While an assistant may control a project, agents there reach only channels it may use too.</p>
    <p className="ui-hint">What they see passes through your own relay at Cloudflare, and goes to Anthropic or OpenAI. A reply can quote your files; Trace takes out only the keys and passwords it recognizes. Leave out projects with patient, client or other regulated information.</p>
    {!status.canEncrypt ? <p className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>This computer cannot encrypt the connector’s key, so it cannot be used here.</span></p>
      : !status.publicKey ? <button className="button primary" disabled={busy} onClick={() => act({ action: 'connector-key' })}>Set up the connector</button>
        : <section className="link-this">
          <h4>Your relay</h4>
          <p className="ui-hint">Publish the relay with this computer’s public key (relay/README.md says how), then enter its address.</p>
          <p className="ui-hint">Public key: <code>{status.publicKey}</code></p>
          <span className="link-code"><input aria-label="Relay address" placeholder={status.host ?? 'trace-connector.your-name.workers.dev'} value={address} maxLength={400} spellCheck={false} onChange={(event) => setAddress(event.target.value)} /><button className="button secondary" disabled={busy || !address.trim()} onClick={() => act({ action: 'connector-address', address }, () => setAddress(''))}>Save address</button></span>
          {status.host && <p className="ui-hint">The connector’s address for Claude and ChatGPT: <code>https://{status.host}/mcp</code></p>}
          {status.widened && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>This version of Trace lets assistants message, start, stop and open agents in projects where you allow it. It stays off until you turn it on.</span></p>}
          {status.enabled ? <><button className="button secondary" disabled={busy} onClick={() => act({ action: 'connector-enable', enabled: false })}><Pause size={16} aria-hidden="true" />Pause</button><p className="ui-hint">Pausing closes the connection at once. Assistants stay signed in, and see nothing until you resume.</p></>
            : <button className="button primary" disabled={busy || !status.host} onClick={() => act({ action: 'connector-enable', enabled: true })}>{paused ? 'Resume' : 'Connect Trace to the relay'}</button>}
          {status.problem && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>{status.problem}</span></p>}
        </section>}
    {status.enabled && <section className="link-this">
      <h4>Connect an assistant</h4>
      {signIn ? <div className="phone-pairing" role="group" aria-label="Sign-in code"><div>
        <p>Add the connector in Claude or ChatGPT now, and type this code on the page that opens:</p>
        <p className="phone-code" aria-label="Sign-in code">{signIn.code.replace(/(.{4})/, '$1 ')}</p>
        <p className="ui-hint">Expires in {left(signIn.expiresAt, now)}. Works once. Type it only on a page you opened yourself, and give it to nobody.</p>
        <button className="quiet-button" disabled={busy} onClick={() => act({ action: 'connector-sign-in', open: false })}>Cancel</button>
      </div></div> : <button className="button secondary" disabled={busy || status.state !== 'connected'} onClick={() => act({ action: 'connector-sign-in', open: true })}>Connect an assistant</button>}
    </section>}
    {status.assistants.map((assistant) => <section key={assistant.id} className="link-this" aria-label={assistant.name}>
      <div className="ui-row"><div className="ui-row-main"><strong>{assistant.name}</strong><small>{assistant.domain} · connected {new Date(assistant.added).toLocaleDateString()} · {assistant.lastUsed ? `last used ${new Date(assistant.lastUsed).toLocaleString()}` : 'not used yet'}</small></div>
        <button className="button danger small" aria-label={`Disconnect ${assistant.name}`} disabled={busy} onClick={() => act({ action: 'connector-disconnect', id: assistant.id })}><X size={16} />Disconnect</button></div>
      {assistant.ended && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>Its 90 days are over, so it can do nothing. Connect it again to go on.</span></p>}
      <p className="ui-hint">{assistant.projects.length ? 'What it may do in each project:' : 'It sees nothing yet. Choose its projects:'}</p>
      {projectsFor(assistant, status.projects).map((project) => <ProjectAccess key={project.directory} assistant={assistant} project={project} busy={busy} act={act} />)}
      <AccountAccess assistant={assistant} accounts={status.accounts} busy={busy} act={act} />
      <SwitchField checked={assistant.full} disabled={busy} onChange={(on) => act({ action: 'connector-full', id: assistant.id, on })}>May act on agents with Full access</SwitchField>
      <p className="ui-hint">Such an agent runs any command without asking, so your yes to the message is the only check left. Trace asks you each time, unless you turn that off for a project above.</p>
    </section>)}
    {status.log.length > 0 && <details className="link-this"><summary>What they asked for</summary>
      <p className="ui-hint">The newest {status.log.length}, kept for 30 days on this computer. What was read is not kept.</p>
      <ul className="connector-log">{status.log.map((entry, index) => <li key={`${entry.at}-${index}`}><time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time> {entry.assistant}: {ASKED[entry.tool] ?? entry.tool}{entry.channel ? ` “${entry.channel}”` : ''}{entry.result === 'ok' ? '' : ` (${CAME[entry.result] ?? REFUSED[entry.result] ?? 'refused'})`}</li>)}</ul>
    </details>}
    {status.publicKey && (removing ? <ConfirmStep question="Remove the connector from this computer? Every assistant is disconnected and the key is deleted. The relay itself stays at Cloudflare until you delete it there (npm run remove)." action="Remove" busy={busy} onConfirm={() => act({ action: 'connector-remove' }, () => setRemoving(false))} onCancel={() => setRemoving(false)} /> : <button className="quiet-button" disabled={busy} onClick={() => setRemoving(true)}>Remove the connector</button>)}
    {error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
  </article>;
}
