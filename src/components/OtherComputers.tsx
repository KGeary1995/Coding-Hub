import { HelpTip } from './HelpTip';
import { SwitchField } from './Switch';
import { useEffect, useState } from 'react';
import { CircleAlert, Monitor, TriangleAlert, X } from 'lucide-react';
import { shownPairingCode, type LinkedComputer, type RemoteStatus } from '../../shared/remote';
import type { ScreenShareStatus, TraceStartStatus } from '../../shared/screen';
import { screen } from '../runtime/screen-channel';
import { workbench } from '../runtime/workbench';
import { refreshLinked } from '../runtime/linked-terminals';
import { useLinkedStore } from '../state/linked-store';
import { useWorkspaceStore } from '../state/workspace-store';
import { HowThisWorks } from './HowThisWorks';

const left = (iso: string, now: number) => { const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; };

/**
 * Settings card for the person's other computers: the ones found through the Drive sync folder, linking one with the
 * code it shows, and a code for linking this one from elsewhere. Linked computers can watch, type into, start and stop
 * each other's channels; each gets a tab, and phones paired with either see both. How linking works is in view until a
 * computer is linked, then folded, as in Phone access.
 */
export function OtherComputersCard() {
  const all = useLinkedStore((state) => state.computers); const [showRemoved, setShowRemoved] = useState(false);
  const removed = all.filter((computer) => computer.hidden); const computers = showRemoved ? all : all.filter((computer) => !computer.hidden);
  const [remote, setRemote] = useState<RemoteStatus | null>(null); const [codes, setCodes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [now, setNow] = useState(Date.now());
  const [share, setShare] = useState<ScreenShareStatus | null>(null); const [start, setStart] = useState<TraceStartStatus | null>(null);
  const status = () => workbench<RemoteStatus>({ action: 'remote-status' }).then(setRemote).catch(() => {});
  useEffect(() => { void screen<ScreenShareStatus>({ action: 'screen-share-status' }).then(setShare).catch(() => {}); void screen<TraceStartStatus>({ action: 'trace-start-status' }).then(setStart).catch(() => {}); }, []);
  useEffect(() => { void status(); void refreshLinked(); const poll = setInterval(() => { void refreshLinked(); }, 10000); return () => clearInterval(poll); }, []);
  const pairing = remote?.pairing?.kind === 'computer' ? remote.pairing : null;
  // While this computer's code shows, count down and watch for the other computer to use it.
  useEffect(() => {
    if (!pairing) return;
    const tick = setInterval(() => setNow(Date.now()), 1000); const poll = setInterval(() => void status(), 3000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [pairing?.code]);
  async function act<T>(work: () => Promise<T>) { setBusy(true); setError(''); try { return await work(); } catch (e) { setError((e as Error).message); return undefined; } finally { setBusy(false); } }
  const link = (computer: LinkedComputer) => act(async () => { useLinkedStore.setState({ computers: await workbench<LinkedComputer[]>({ action: 'linked-link', id: computer.id, code: codes[computer.id] ?? '' }) }); setCodes((current) => ({ ...current, [computer.id]: '' })); });
  const unlink = (computer: LinkedComputer) => act(async () => { useLinkedStore.setState({ computers: await workbench<LinkedComputer[]>({ action: 'linked-unlink', id: computer.id }) }); });
  const hide = (computer: LinkedComputer, hidden: boolean) => act(async () => { useLinkedStore.setState({ computers: await workbench<LinkedComputer[]>({ action: 'linked-hide', id: computer.id, hidden }) }); if (!hidden && removed.length === 1) setShowRemoved(false); });
  const linkedHere = remote?.devices.filter((device) => device.kind === 'computer') ?? [];
  const linked = linkedHere.length > 0 || computers.some((computer) => computer.linked); const ready = Boolean(remote?.listening && remote.tailscale.serving); const connected = computers.filter((item) => item.connected).length;
  return <article className="storage-card ui-card settings-card other-computers" aria-labelledby="other-computers-title">
    <div className="ui-card-head"><Monitor aria-hidden="true" /><h3 id="other-computers-title">Other computers</h3><span className={`ui-badge dot storage-status ${connected ? 'success saved' : 'neutral'}`}>{connected ? `${connected} connected` : 'None connected'}</span>
      {ready && !pairing && <div className="ui-card-actions"><button className="button secondary small" disabled={busy} onClick={() => void act(async () => setRemote(await workbench<RemoteStatus>({ action: 'remote-pair', kind: 'computer' })))}>Show link code</button></div>}</div>
    {!linked && <p>Watch, type into, start and stop the channels on your other computers, each in its own tab.</p>}
    {!linked && <p className="ui-hint">To link two computers, press Show link code on one of them and enter the code on the other.{!ready && ' Set up Phone access first, above.'}</p>}
    {!computers.length && <p className="ui-hint">No other computers yet. On each computer, turn on Phone access with Tailscale HTTPS; computers on your Tailscale account appear here within a minute.</p>}
    {computers.length > 0 && <ul className="ui-list linked-computers" aria-label="Other computers">{computers.map((computer) => <li key={computer.id} className="ui-row">
      <div className="ui-row-main"><strong>{computer.name}</strong>
      <small>{computer.hidden ? 'Removed from this list' : computer.linked ? (computer.connected ? `Connected · ${computer.channels.length} ${computer.channels.length === 1 ? 'channel' : 'channels'}` : computer.error ?? 'Connecting…') : computer.url ? computer.error ?? 'Not linked' : 'Phone access with Tailscale HTTPS is not set up there yet'}</small></div>
      {computer.linked
        ? <div className="ui-actions"><button className="button secondary small" disabled={!computer.connected} onClick={() => useWorkspaceStore.setState({ computerId: computer.id, activeView: 'computer' })}>Open</button><button className="button danger small" aria-label={`Unlink ${computer.name}`} disabled={busy} onClick={() => void unlink(computer)}><X size={16} />Unlink</button></div>
        : computer.hidden ? <button className="button secondary small" aria-label={`Put ${computer.name} back on the list`} disabled={busy} onClick={() => void hide(computer, false)}>Put back</button>
        : <div className="ui-actions">{computer.url && <span className="link-code"><input aria-label={`Link code from ${computer.name}`} placeholder="Code from that computer" value={codes[computer.id] ?? ''} maxLength={20} spellCheck={false} autoCapitalize="characters" onChange={(event) => setCodes((current) => ({ ...current, [computer.id]: event.target.value.toUpperCase() }))} onKeyDown={(event) => { if (event.key === 'Enter' && codes[computer.id]) void link(computer); }} /><button className="button primary" disabled={busy || !codes[computer.id]?.trim()} onClick={() => void link(computer)}>Link</button></span>}<button className="button secondary small" aria-label={`Remove ${computer.name} from the list`} title="Takes it off this list, on this computer only" disabled={busy} onClick={() => void hide(computer, true)}><X size={16} />Remove</button></div>}
    </li>)}</ul>}
    {removed.length > 0 && <button className="quiet-button" aria-expanded={showRemoved} onClick={() => setShowRemoved(!showRemoved)}>{showRemoved ? 'Hide removed computers' : `Show removed computers (${removed.length})`}</button>}
    {ready && pairing && <div className="phone-pairing" role="group" aria-label="Link code">
      <div>
        <p>On the other computer, open Settings → Phone and computers and enter this code next to this computer’s name:</p>
        <p className="phone-code" aria-label="Link code">{shownPairingCode(pairing.code)}</p>
        <p className="ui-hint">Expires in {left(pairing.expiresAt, now)}. Works once. A computer linked with it can start and stop channels here.</p>
        <button className="quiet-button" disabled={busy} onClick={() => void act(async () => setRemote(await workbench<RemoteStatus>({ action: 'remote-cancel-pairing' })))}>Cancel</button>
      </div>
    </div>}
    {linkedHere.length > 0 && <section className="link-plain"><h4>Can control this computer’s channels</h4>
      <ul className="ui-list" aria-label="Computers linked to this one">{linkedHere.map((device) => <li key={device.id} className="ui-row">
        <div className="ui-row-main"><strong>{device.name}</strong><small>Linked {new Date(device.createdAt).toLocaleDateString()}{device.lastSeen ? ` · last seen ${new Date(device.lastSeen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}</small></div>
        <button className="button danger small" aria-label={`Remove ${device.name}`} disabled={busy} onClick={() => void act(async () => setRemote(await workbench<RemoteStatus>({ action: 'remote-revoke', id: device.id })))}><X size={16} />Remove</button>
      </li>)}</ul></section>}
    {/* Who else gets to see these channels stays in view, not behind a fold: it is what linking gives away. */}
    {linked && <p className="ui-hint">A phone paired with either computer sees the channels of both.</p>}
    {start?.supported && <section className="link-this">
      <SwitchField checked={start.enabled} disabled={busy} onChange={(on) => { const enabled = on; void act(async () => setStart(await screen<TraceStartStatus>({ action: 'trace-start-set', enabled }))); }}>Let my other computers start Trace here</SwitchField>
      {/* What runs, and from when, stays in view: it runs while Trace is closed. */}
      <p className="ui-hint">{start.enabled ? (start.linked ? `A small Trace service starts when you sign in${share?.supported ? ' to Windows' : ' (System Settings → General → Login Items lists Trace)'}, so it works while Trace is closed. Only a linked computer’s key is accepted, never a phone’s. ${start.running ? 'It is running.' : 'It is not running yet.'}` : 'It starts once a computer is linked to this one.') : 'Your other computers can’t start Trace here while it is closed.'}</p>
    </section>}
    {share?.supported && <section className="link-this">
      <div className="ui-help-line"><h4>Share this screen</h4><HelpTip label="Help: opening this screen from elsewhere" text="A linked computer opens it with Screen on this computer’s tab, and a paired phone with Screen in its app." /></div>
      <SwitchField checked={share.enabled} disabled={busy || (!ready && !share.enabled)} onChange={(on) => { const enabled = on; void act(async () => setShare(await screen<ScreenShareStatus>({ action: 'screen-share-set', enabled }))); }}>Let linked computers see and control this screen</SwitchField>
      {share.enabled && <SwitchField checked={share.elevated} disabled={busy} onChange={(on) => { const elevated = on; void act(async () => setShare(await screen<ScreenShareStatus>({ action: 'screen-share-set', enabled: true, elevated }))); }}>Also control apps running as administrator</SwitchField>}
      {share.enabled && share.problem && <p className="ui-banner danger" role="alert"><TriangleAlert aria-hidden="true" /><span>{share.problem}</span></p>}
      {/* Who else can see and control this screen, and that it runs with Trace closed, stay in view. */}
      <div><p className="ui-hint">A paired phone with <strong>Can start and stop agents</strong> on can see and control it too.</p>
      <p className="ui-hint">A Trace service starts when you sign in to Windows, so it works while Trace is closed.</p></div>
      {share.enabled && <p className="ui-banner warning"><TriangleAlert aria-hidden="true" /><span>{share.elevated ? 'A small helper presses keys and moves the mouse as administrator every time you sign in, without asking (a scheduled task starts it). It runs from Program Files\\Trace Input, which only administrators can change, and does nothing but press keys and move the mouse. Anyone viewing this screen also controls apps running as administrator, and any program running as you can send the helper keys and clicks too. Windows prompts and the lock screen still cannot be controlled. Turning this off asks Windows’ permission again to remove the helper.' : 'Windows lets only a program running as administrator control apps that run as administrator. Turning this on asks Windows’ permission once (an administrator account is needed). The cost: a small helper in Program Files then presses keys and moves the mouse as administrator at every sign-in without asking, for Trace and for any other program running as you; and anyone viewing this screen controls apps running as administrator.'}</span></p>}
      {share.enabled && <p className="ui-hint">{share.running ? 'Sharing: the service is running.' : 'The service is not running. Turn this off and on again.'}</p>}
      {!ready && !share.enabled && <p className="ui-hint">Set up Phone access first, above.</p>}
    </section>}
    {/* What is only how to: what each computer needs, kept closed until asked for (docs/design/midnight, section 7). */}
    <HowThisWorks><p>Computers find each other on your tailnet and through the Drive sync folder, and connect over Tailscale; each link’s key stays on this computer.{linked && ' To link another, press Show link code on one computer and enter the code on the other.'}</p><p>The other computer reaches this one the same way your phone does. Every link needs a code made on the computer being linked to, and a computer you unlink stays unlinked until you link it with a new code.</p>{share?.supported && <p>To share this screen, this computer must be on, awake and unlocked. A Trace icon by the clock shows while someone is watching, with <strong>Disconnect</strong>.</p>}{start?.supported && <p>When Trace is closed here, a linked computer starts it with Start Trace on this computer’s tab. Restart and Update there work while Trace runs.</p>}</HowThisWorks>
    {error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
  </article>;
}
