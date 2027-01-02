import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CircleAlert, KeyRound, MessagesSquare, RefreshCw, Send, X } from 'lucide-react';
import { MAX_OWNERS, shownCode, type DiscordState, type DiscordView } from '../../shared/bot-discord';
import { workbench } from '../runtime/workbench';
import { useWorkspaceStore } from '../state/workspace-store';
import { ConfirmStep } from './ConfirmStep';
import { HowThisWorks } from './HowThisWorks';

/** Discord's state in a word or two, and the badge's tone. */
export const DISCORD_STATE: Record<DiscordState, [string, string]> = { off: ['Off', 'neutral'], connecting: ['Connecting', 'neutral'], invite: ['Invite the bot', 'warning'], pairing: ['Pair with your server', 'warning'], connected: ['Connected', 'success saved'], away: ['Can’t reach Discord', 'warning'], stopped: ['Stopped', 'danger'] };
/**
 * A setup step's class (done, current or later) and, for the step to do now, aria-current, so a screen reader says it
 * too; `announce` false for steps 2 to 4, which go with step 1 until the token is saved (one current step is said).
 */
export const stepProps = (stage: 'done' | 'current' | 'later', announce = true) => ({ className: stage, ...(announce && stage === 'current' ? { 'aria-current': 'step' as const } : {}) });
type Answer = DiscordView & { test?: { ok: boolean; text: string } };
const left = (iso: string, now: number) => { const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; };

/** The token box: write-only. What is typed goes to the host once, with Check and save, and is cleared from the window at once. */
function TokenField({ busy, onSave, label }: { busy: boolean; onSave: (token: string) => Promise<boolean>; label: string }) {
  const [token, setToken] = useState('');
  return <form className="discord-token" onSubmit={(e) => { e.preventDefault(); const value = token; void onSave(value).then((saved) => { if (saved) setToken(''); }); }}>
    <input type="password" aria-label={label} autoComplete="off" spellCheck={false} maxLength={400} value={token} placeholder="Paste the bot token" onChange={(e) => setToken(e.target.value)} />
    <button className="button primary small" disabled={busy || !token.trim()}><KeyRound aria-hidden="true" />Check and save</button>
  </form>;
}

/** The code to type in the server, and whether Trace has read a message there that held none: it reads the channel, but the code was not in it. */
export function PairingCode({ pairing, server, now, busy, onCancel }: { pairing: NonNullable<DiscordView['pairing']>; server: string; now: number; busy: boolean; onCancel: () => void }) {
  return <div className="phone-pairing discord-pairing" role="group" aria-label="Pairing code"><div>
    <p>Type this code in any channel of {server}:</p>
    <p className="phone-code" aria-label="Pairing code">{shownCode(pairing.code)}</p>
    <p className="ui-hint">Expires in {left(pairing.expiresAt, now)}. Works once. {pairing.triesLeft < 5 ? `${pairing.triesLeft} wrong ${pairing.triesLeft === 1 ? 'code' : 'codes'} more cancel it.` : 'Five wrong codes cancel it.'} Trace deletes the message once it has read it. In a private channel, add the Trace bot to the channel first, or it cannot read the code there.</p>
    {pairing.heard && <p className="ui-hint" role="status">Trace read a message in {server}, but it had no code in it. Send the code by itself.</p>}
    <button type="button" className="quiet-button small" disabled={busy} onClick={onCancel}>Cancel</button></div></div>;
}

/**
 * Settings → Discord (docs/bots.md, section 18): connecting the owner's own Discord app step by step (a private server, the
 * app named Trace and its bot, the token, the invite, pairing by a code typed in the server), then where it stands: the
 * bot, the server, owners, each bot's channel with Send a test, Replace token and Disconnect. The token is never shown:
 * it goes in once and Trace keeps it encrypted.
 */
export function DiscordCard() {
  const [view, setView] = useState<Answer | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [setup, setSetup] = useState(false);
  const [replacing, setReplacing] = useState(false); const [leaving, setLeaving] = useState(false); const [tested, setTested] = useState<Record<string, { ok: boolean; text: string }>>({}); const [now, setNow] = useState(() => Date.now());
  const working = useRef(false);
  const read = () => void workbench<Answer>({ action: 'discord-status' }).then(setView).catch((e: Error) => setError(e.message));
  useEffect(() => { read(); return window.codingHub?.onBotsChanged?.(read); }, []);
  // While a code waits, its time left counts down; while the bot waits to be invited or paired, the state is read again.
  const waiting = view?.state === 'invite' || view?.state === 'pairing' || view?.state === 'connecting';
  useEffect(() => { if (!waiting && !view?.pairing) return; const timer = setInterval(() => { setNow(Date.now()); if (waiting) read(); }, 2000); return () => clearInterval(timer); }, [waiting, Boolean(view?.pairing)]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (request: Parameters<typeof workbench>[0]): Promise<Answer | null> => {
    if (working.current) return null; working.current = true; setBusy(true); setError('');
    try { const value = await workbench<Answer>(request); setView(value); return value; } catch (e) { setError((e as Error).message); return null; } finally { working.current = false; setBusy(false); }
  };
  const save = async (token: string) => { const value = await run({ action: 'discord-connect', token }); if (value) { setReplacing(false); setSetup(false); } return Boolean(value); };
  const test = (botId: string) => void run({ action: 'discord-test', botId }).then((value) => { if (value?.test) setTested({ ...tested, [botId]: value.test }); });
  const head = (state: DiscordState | null) => <div className="ui-card-head"><MessagesSquare aria-hidden="true" /><h3 id="discord-title">Discord</h3>{state && <span className={`ui-badge dot storage-status ${DISCORD_STATE[state][1]}`}>{DISCORD_STATE[state][0]}</span>}</div>;
  if (!view) return <article className="storage-card ui-card settings-card discord-card" aria-labelledby="discord-title">{head(null)}{error ? <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p> : <p className="ui-hint">Checking Discord…</p>}</article>;
  const off = view.state === 'off'; const tokenSaved = !off; const invited = Boolean(view.server); const paired = view.owners.length > 0; const several = view.servers.length > 1;
  // The steps show while setting up, until an owner is paired.
  const steps = off ? setup : !paired && view.state !== 'stopped';
  /** Each step done (a tick), to do now (steps 1 to 4 go together until the token is saved), or later (dimmed). */
  const stage = (done: boolean, now: boolean) => done ? 'done' : now ? 'current' : 'later';
  const tokenStep = stage(tokenSaved, true); const inviteStep = stage(invited, tokenSaved); const pairStep = stage(paired, tokenSaved && (invited || several));
  return <article className="storage-card ui-card settings-card discord-card" aria-labelledby="discord-title">
    {head(view.state)}
    <p>Bots post their alerts, and their results if you choose, to your own private Discord server, one channel per bot. Write in a bot’s channel to talk to it, and answer its approvals there.</p>
    {!view.encryption && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>This computer cannot encrypt secrets (no keychain or credential store is available), so Trace cannot keep a Discord bot token here.</span></p>}
    {view.problem && <div role="alert" className="ui-banner danger discord-problem"><CircleAlert aria-hidden="true" /><span>{view.problem}</span><button type="button" className="button secondary small" disabled={busy} onClick={() => void run({ action: 'discord-retry' })}><RefreshCw aria-hidden="true" />Try again</button></div>}
    {view.warning && (view.retry ? <div role="status" className="ui-banner warning discord-problem"><CircleAlert aria-hidden="true" /><span>{view.warning}</span><button type="button" className="button secondary small" disabled={busy} onClick={() => void run({ action: 'discord-retry' })}><RefreshCw aria-hidden="true" />Try again</button></div>
      : <p role="status" className="ui-banner warning"><CircleAlert aria-hidden="true" /><span>{view.warning}</span></p>)}
    {view.talkNotice && <div role="status" className="ui-banner info discord-talk-notice"><MessagesSquare aria-hidden="true" /><span>New: you can now write to bots in their Discord channels, and answer their approvals there with buttons. It is on for every bot that posts to Discord, and those bots’ chats now ask before Trace’s safe commands (npm test, builds). To keep a bot one way, turn off Talk to this bot from Discord in its settings.</span>
      <button type="button" className="button secondary small" disabled={busy} onClick={() => void run({ action: 'discord-talk-notice' })}>Got it</button></div>}
    {off && !setup && <div className="ui-actions"><button type="button" className="button primary" disabled={!view.encryption} onClick={() => setSetup(true)}>Connect Discord</button></div>}
    {steps && <ol className="phone-steps discord-steps">
      <li {...stepProps(tokenStep)}><strong>Make a private server.</strong> In Discord, choose Add a Server (the + at the left), then Create My Own, then For me and my friends. Name it as you like; only you need to be in it.</li>
      <li {...stepProps(tokenStep, false)}><strong>Make an app named Trace.</strong> In the Developer Portal, choose New Application, name it Trace, agree to the terms and choose Create.
        <button type="button" className="button secondary small" onClick={() => void run({ action: 'discord-portal' })}>Open the Developer Portal<ArrowUpRight aria-hidden="true" /></button></li>
      <li {...stepProps(tokenStep, false)}><strong>Set up its bot.</strong> On the app’s Bot page: choose Reset Token, then Copy. Turn on <b>Message Content Intent</b>. Turn off <b>Public Bot</b>. Choose Save Changes. Leave <b>Interactions Endpoint URL</b> (General Information) empty, so approval buttons reach Trace.</li>
      <li {...stepProps(tokenStep, false)}><strong>Paste the token here.</strong> Trace checks it with Discord, keeps it encrypted and never shows it again. From then on, bots’ alerts (and their answers, if you choose) are sent to Discord and stored by Discord, on its servers.
        {!tokenSaved && <TokenField busy={busy || !view.encryption} onSave={save} label="Discord bot token" />}</li>
      <li {...stepProps(inviteStep)}><strong>Invite the bot to your server.</strong> {invited ? <>It is in <b>{view.server!.name}</b>.</> : <>Choose your new server on the page that opens, then Authorize. Trace keeps the bot in that one server and leaves any other. The link asks for Manage Roles so Trace can keep the bots’ channels private to you.
        {' '}<button type="button" className={`button ${tokenSaved ? 'primary' : 'secondary'} small`} disabled={busy || !view.invite} onClick={() => void run({ action: 'discord-invite' })}>Open the invite link<ArrowUpRight aria-hidden="true" /></button></>}</li>
      <li {...stepProps(pairStep)}><strong>Pair with your server.</strong> {invited || several ? 'Type the code below in any channel of your server.' : 'Trace then shows a code to type in any channel of your server.'} Whoever sends it becomes an owner; only owners and the bot see the bots’ channels.
        {(invited || several) && !view.pairing && !paired && <>{' '}<button type="button" className="button primary small" disabled={busy} onClick={() => void run({ action: 'discord-pair' })}>Make a pairing code</button></>}</li>
    </ol>}
    {view.pairing && <PairingCode pairing={view.pairing} server={view.server?.name ?? (several ? 'the server Trace should use' : 'your server')} now={now} busy={busy} onCancel={() => void run({ action: 'discord-pair-cancel' })} />}
    {tokenSaved && <dl className="settings-facts discord-facts">
      <dt>Bot</dt><dd>{view.bot?.name ?? 'Checking…'}</dd>
      <dt>Server</dt><dd>{view.server?.name ?? (several ? `Not chosen yet: it is in ${view.servers.map((item) => item.name).join(', ')}` : 'Not invited yet')}</dd>
      <dt>Owners</dt><dd>{paired ? <ul className="discord-owners">{view.owners.map((owner) => <li key={owner.id}><span>{owner.name}</span><button type="button" className="quiet-button small" aria-label={`Remove ${owner.name}`} disabled={busy} onClick={() => void run({ action: 'discord-owner-remove', id: owner.id })}><X aria-hidden="true" />Remove</button></li>)}
        {view.owners.length < MAX_OWNERS && !view.pairing && <li><button type="button" className="button secondary small" disabled={busy} onClick={() => void run({ action: 'discord-pair' })}>Add an owner</button></li>}</ul> : 'None yet'}</dd>
      <dt>Talking to bots</dt><dd>Messages to bots today: {view.turnsToday}. Approvals from Discord today: {view.approvalsToday}.</dd>
      <dt>Not acted on</dt><dd>{view.ignored} from others, and {view.ownerMessages} from owners outside the bots’ channels, so far.</dd>
    </dl>}
    {tokenSaved && invited && <div className="discord-channels"><h4>Bots’ channels</h4>
      {view.channels.length ? <ul className="ui-list">{view.channels.map((item) => <li key={item.botId} className="ui-row"><div className="ui-row-main"><strong>{item.bot}</strong>
        <small className={item.note ? 'error-message' : undefined}>{item.note ?? (item.channel ? `Posts in #${item.channel}` : paired ? 'Its channel is being made.' : 'Its channel is made once you pair.')}</small>
        {tested[item.botId] && <small className={tested[item.botId].ok ? 'ui-hint' : 'error-message'} role="status">{tested[item.botId].text}</small>}</div>
        {item.channel && <div className="ui-actions"><button type="button" className="button secondary small" disabled={busy} onClick={() => test(item.botId)}><Send aria-hidden="true" />Send a test</button></div>}</li>)}</ul>
        : <p className="ui-hint discord-none">No bot posts yet. Turn on Post to Discord in a bot’s settings. <button type="button" className="quiet-button small" onClick={() => useWorkspaceStore.getState().setView('bots')}>Open Bots</button></p>}</div>}
    {tokenSaved && <div className="discord-token-actions">
      {replacing ? <><TokenField busy={busy || !view.encryption} onSave={save} label="New Discord bot token" /><button type="button" className="quiet-button small" onClick={() => setReplacing(false)}>Keep the saved token</button></>
        : <button type="button" className="button secondary small" disabled={busy} onClick={() => setReplacing(true)}><KeyRound aria-hidden="true" />Replace token</button>}
      {leaving ? <ConfirmStep question="Disconnect Discord? Trace forgets the token, the server and its owners. The bot and its channels stay in Discord." action="Disconnect" busy={busy} onCancel={() => setLeaving(false)} onConfirm={() => { setLeaving(false); void run({ action: 'discord-disconnect' }); }} />
        : <button type="button" className="button danger small" disabled={busy} onClick={() => setLeaving(true)}>Disconnect</button>}
    </div>}
    {error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
    <HowThisWorks><p>Trace connects to Discord as your own bot while it runs. Each bot whose Post to Discord is on gets a private channel under a Trace category (only the owners and the bot see it): what its routines’ Tell me tells (failures, Notify lines, or every run’s summary), and, if you choose, each finished run’s whole answer, split into messages or attached as a file when it is long. Quiet hours make these silent instead of holding them. Mentions never ping anyone and links show no preview; text from a run that read outside text is labelled and its links taken out. What is posted is sent to Discord and stored by Discord, as any message there is. With no owner paired, nothing is posted.</p>
      <p>The bot token is the one secret Trace keeps for itself: encrypted by this computer, never shown again, and never in backups, sync, the phone or logs. While Trace is closed, only a short notice is posted: that a routine failed, or finished with an answer to post. The answer itself comes when Trace opens. The background runner posts it through a webhook of that bot’s channel alone, and never gets the bot token.</p>
      <p>An owner’s message in a bot’s channel goes to that bot as a turn in its chat (Claude Code, Codex and Gemini CLI bots), at most 60 a day, at Ask unless its settings say Allow edits; never Full access. From here a Codex bot asks before every edit too, also at Allow edits, and a Gemini CLI bot works at Ask only. Its reply comes back there, and its approvals come as Yes and No buttons only the owners can press; one nobody answers in time counts as No. A few words are Trace’s own commands: run, pause, resume, resume all, stop, status, team (what each bot of its team is doing) and help. Messages sent while Trace was closed are answered when it opens. Other people’s messages are never acted on.</p></HowThisWorks>
  </article>;
}
