import { useEffect, useState } from 'react';
import { Bot, CircleAlert, Pause, X } from 'lucide-react';
import type { ConnectorRequest, ConnectorStatus } from '../../shared/connector';
import { askConnector, useConnector } from '../state/connector-store';
import { ConfirmStep } from './ConfirmStep';
import { SwitchField } from './Switch';

const left = (iso: string, now: number) => { const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; };
const STATES: Record<ConnectorStatus['state'], [string, string]> = { off: ['Off', 'neutral'], connecting: ['Connecting…', 'neutral'], connected: ['Connected', 'success saved'], problem: ['Not connected', 'warning'] };

/** The log in words: a tool, and why a call was not answered. */
const ASKED: Record<string, string> = { list_channels: 'listed the channels', read_channel: 'read', wait_for_channel: 'waited for', list_tasks: 'listed the tasks' };
const REFUSED: Record<string, string> = { BUSY: 'refused: too many requests', CHANNEL: 'refused: no such channel for it', ARGUMENTS: 'refused: not understood', TOOL: 'refused: no such tool', GRANT: 'refused: disconnected', FAILED: 'Trace could not answer' };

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
    <p>Let Claude or ChatGPT see the agents in the projects you choose: their state, their replies and the project’s tasks. They can only read: this version sends nothing to an agent.</p>
    <p className="ui-hint">What they see passes through your own relay at Cloudflare, and goes to Anthropic or OpenAI. A reply can quote your files; Trace takes out only the keys and passwords it recognizes. Leave out projects with patient, client or other regulated information.</p>
    {!status.canEncrypt ? <p className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>This computer cannot encrypt the connector’s key, so it cannot be used here.</span></p>
      : !status.publicKey ? <button className="button primary" disabled={busy} onClick={() => act({ action: 'connector-key' })}>Set up the connector</button>
        : <section className="link-this">
          <h4>Your relay</h4>
          <p className="ui-hint">Publish the relay with this computer’s public key (relay/README.md says how), then enter its address.</p>
          <p className="ui-hint">Public key: <code>{status.publicKey}</code></p>
          <span className="link-code"><input aria-label="Relay address" placeholder={status.host ?? 'trace-connector.your-name.workers.dev'} value={address} maxLength={400} spellCheck={false} onChange={(event) => setAddress(event.target.value)} /><button className="button secondary" disabled={busy || !address.trim()} onClick={() => act({ action: 'connector-address', address }, () => setAddress(''))}>Save address</button></span>
          {status.host && <p className="ui-hint">The connector’s address for Claude and ChatGPT: <code>https://{status.host}/mcp</code></p>}
          {status.widened && <p className="ui-banner warning" role="status"><CircleAlert aria-hidden="true" /><span>This version of Trace lets assistants read agents’ replies and tasks, not only see their names. It stays off until you turn it on.</span></p>}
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
      <p className="ui-hint">{assistant.projects.length ? 'It reads the channels and tasks in these projects:' : 'It sees nothing yet. Choose its projects:'}</p>
      {status.projects.map((project) => <div key={project.directory}><SwitchField checked={assistant.projects.includes(project.directory)} disabled={busy || Boolean(project.refusal)} onChange={(on) => act({ action: 'connector-project', id: assistant.id, directory: project.directory, on })}>{project.name}</SwitchField><p className="ui-hint">{project.refusal ?? project.directory}</p></div>)}
    </section>)}
    {status.log.length > 0 && <details className="link-this"><summary>What they asked for</summary>
      <p className="ui-hint">The newest {status.log.length}, kept for 30 days on this computer. What was read is not kept.</p>
      <ul className="connector-log">{status.log.map((entry, index) => <li key={`${entry.at}-${index}`}><time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time> {entry.assistant}: {ASKED[entry.tool] ?? entry.tool}{entry.channel ? ` “${entry.channel}”` : ''}{entry.result === 'ok' ? '' : ` (${REFUSED[entry.result] ?? 'refused'})`}</li>)}</ul>
    </details>}
    {status.publicKey && (removing ? <ConfirmStep question="Remove the connector from this computer? Every assistant is disconnected and the key is deleted. The relay itself stays at Cloudflare until you delete it there (npm run remove)." action="Remove" busy={busy} onConfirm={() => act({ action: 'connector-remove' }, () => setRemoving(false))} onCancel={() => setRemoving(false)} /> : <button className="quiet-button" disabled={busy} onClick={() => setRemoving(true)}>Remove the connector</button>)}
    {error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
  </article>;
}
