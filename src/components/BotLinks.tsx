import { useState } from 'react';
import { KeyRound, MessagesSquare, Replace, Send } from 'lucide-react';
import { runsAlone, type BotEngine, type BotLevel } from '../../shared/bots';
import { MAX_WEBHOOK_URL, SEND_POLICIES, SEND_WORDS, SHAPE_WORDS, WEBHOOK_RULE, webhookShape, type SendPolicy } from '../../shared/bot-webhook';
import { MAX_CHAIN_STEPS, MAX_HANDOFF_INSTRUCTION, NO_HANDOFF, type HandoffSettings, type HandoffTarget } from '../../shared/bot-handoff';
import { ForDevelopers } from './HowThisWorks';
import { APPROVAL_MAX, APPROVAL_MIN, APPROVAL_MINUTES, discordCeiling, discordLevelWords, takesDiscord, type DiscordBotSettings, type DiscordState } from '../../shared/bot-discord';

/**
 * The minutes an approval waits in Discord, within its range. The field keeps what is typed until the person leaves it
 * (an emptied field used to snap to 5, so typing 20 after it made 520, saved as 60); a save takes this too.
 */
export const approvalWait = (minutes: number | undefined) => Math.min(APPROVAL_MAX, Math.max(APPROVAL_MIN, Math.round(minutes ?? APPROVAL_MINUTES) || APPROVAL_MIN));
const TARGETS: Record<HandoffTarget, string> = { chat: 'In its chat', fresh: 'On its own, then reports in its chat' };

/**
 * "Jobs from other bots" in a bot's settings (docs/bots.md, section 16): which bots may hand it work, what it does with a
 * job and where the job runs. Off (accepts from no one) until a bot is ticked. A Gemini CLI or
 * custom agent's bot has no run on its own (`runsAlone`), so its jobs run in its chat.
 */
/** `bare`: its legend is for screen readers only, where a section's heading already names it (the bot editor's More section). */
export function BotHandoffField({ id, engine, bots, value, onChange, bare = false }: { id?: string; engine: BotEngine['engine']; bots: { id: string; name: string }[]; value: HandoffSettings | null; onChange: (value: HandoffSettings) => void; bare?: boolean }) {
  const legend = <legend className={bare ? 'tr-sr-only' : undefined}>Jobs from other bots</legend>;
  const settings = value ?? NO_HANDOFF(); const others = bots.filter((bot) => bot.id !== id);
  const set = (change: Partial<HandoffSettings>) => onChange({ ...settings, ...change });
  return <fieldset className="bot-list-field bot-handoff">{legend}
    {!others.length ? <small className="ui-hint">Add another bot first. Then it can hand this bot work by ending a run with a Handoff line.</small> : <>
      <fieldset className="scheduled-job-days"><legend>Bots that may hand it work</legend>
        {others.map((bot) => <label key={bot.id} className="ui-check"><input type="checkbox" checked={settings.acceptsFrom.includes(bot.id)} onChange={(e) => set({ acceptsFrom: e.target.checked ? [...settings.acceptsFrom, bot.id] : settings.acceptsFrom.filter((item) => item !== bot.id) })} />{bot.name}</label>)}</fieldset>
      {settings.acceptsFrom.length > 0 && <>
        <label className="ui-field">What it should do with a job<textarea aria-label="Handoff instruction" rows={3} maxLength={MAX_HANDOFF_INSTRUCTION} value={settings.instruction} onChange={(e) => set({ instruction: e.target.value })} placeholder="For example: Review the pull request it names and list what to fix. Never push or merge." /></label>
        <div className="task-form-pair">
          <label className="ui-field">Where a job runs<select aria-label="Handoff target" value={runsAlone(engine) ? settings.target : 'chat'} disabled={!runsAlone(engine)} onChange={(e) => set({ target: e.target.value as HandoffTarget })}>{(Object.keys(TARGETS) as HandoffTarget[]).filter((target) => runsAlone(engine) || target === 'chat').map((target) => <option key={target} value={target}>{TARGETS[target]}</option>)}</select></label>
          <label className="ui-check bot-handoff-pause"><input type="checkbox" checked={settings.paused} onChange={(e) => set({ paused: e.target.checked })} />Paused</label>
        </div>
        <label className="ui-check"><input type="checkbox" checked={settings.acceptsOutside === true} onChange={(e) => set({ acceptsOutside: e.target.checked })} />Take jobs from runs that read outside text</label>
        <small className="ui-hint">Off: a job from a run that read a GitHub issue, a comment or a webhook is refused, so outside words never reach what this bot may do. On: it is taken, marked as outside text.</small>
      </>}
      <small className="ui-hint">A job runs as this bot’s own run: at what its routines may do, within its runs a day, one at a time. Every job is given to it as a bot’s request, never as your words. At most {MAX_CHAIN_STEPS} bots in a row; a bot that hands off 20 jobs in 5 minutes waits 10 minutes. Pause all stops them.</small>
    </>}
  </fieldset>;
}

/**
 * "Messages from channels" in a bot's settings (docs/bots.md, section 26): whether agents in its project's channels may
 * message it. A bot in its own folder has no project.
 */
export function BotChannelsField({ engine, own, value, onChange, edits = false, onEdits, copy = false, note, level = 'ask' }: { engine: BotEngine['engine']; own: boolean; value: boolean; onChange: (value: boolean) => void;
  /** May it change files for them, in its own copy of the project; `copy`: it works in one (null: known once it is saved). */ edits?: boolean; onEdits?: (value: boolean) => void; copy?: boolean | null; /** Why a copy counts as a project of its own (BotView `copyNote`). */ note?: string; level?: BotLevel }) {
  if (own) return <div className="ui-field"><small className="ui-hint">This bot works in its own folder, so there are no channels in its project to message it.</small></div>;
  const cannot = !runsAlone(engine) ? 'Only a Claude Code or Codex bot can do this.' : copy === null ? 'Save the bot with this folder first: Trace then sees whether it is a copy of the project.' : !copy && note ? note : !copy ? 'Only for a bot whose folder is a copy of the project (a Git worktree), not your own folder.' : level === 'ask' ? 'This bot is at Ask. Choose Allow edits for it first.' : null;
  return <div className="ui-field"><label className="ui-check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />Let agents in this project’s channels message it</label>
    <small className="ui-hint">A message is given to it as an agent’s request, never as your words, and never stops to ask you: it can read the project and answer, and anything that would need your approval is declined. Each one counts as one of its runs a day. An assistant you connected, such as Claude or ChatGPT, can have an agent it controls in this project send one. If you ask an agent to tell this bot something for you, Trace shows you the text first, with Send as me. Needs Settings → Agents → Let agents see and message other channels.</small>
    {value && onEdits && <><label className="ui-check"><input type="checkbox" checked={edits} disabled={cannot !== null && !edits} onChange={(e) => onEdits(e.target.checked)} />Let it change files for them, in its own copy of the project</label>
      <small className="ui-hint">{cannot ? `${cannot} ` : ''}It then edits, runs the project’s checks and commits there without asking you. Trace approves nothing outside that copy, no push, no merge and nothing on GitHub. An agent in a channel that Claude or ChatGPT can control gets this only while that assistant acts in the project without asking you. It cannot hold back what your own Claude Code or Codex rules allow, or the code it wrote: the checks run that with the same access to this computer as any program you start. So look at its work before you use it. Off: to have it change something, tell it yourself.</small></>}</div>;
}
/**
 * A web address as a form holds it: `url` a new address being written; `shown` the saved one, masked (the window never has
 * the address itself, which can be a secret: Slack's, Discord's), kept while no new one is written.
 */
export interface HookValue { url: string; send: SendPolicy; local: boolean; shown?: string }
/**
 * "Also send results to" (a routine) or "Send results to a web address" (a bot, for its routines that have none of their
 * own): the address, what goes there, and whether a local network address is allowed (docs/bots.md, section 17). A saved
 * address shows masked, with Replace address and Remove; once saved, Send a test and New secret, whose secret is shown once.
 */
export function BotSendField({ legend, value, onChange, saved, fallback, busy, onTest, onSecret, bare = false }: { legend: string; bare?: boolean; value: HookValue | null; onChange: (value: HookValue | null) => void; /** The address is saved as shown (a test and a new secret go to it). */ saved: boolean;
  /** For a routine: the bot's address (masked), used while it has none of its own. */ fallback?: string; busy: boolean; onTest: () => Promise<{ ok: boolean; text: string } | null>; onSecret: () => void }) {
  const hook = value ?? { url: '', send: 'important' as SendPolicy, local: false }; const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null); const [replacing, setReplacing] = useState(false);
  // While a saved address is kept, an empty box keeps it; with none saved, an empty box is none.
  const set = (change: Partial<HookValue>) => { setTested(null); const next = { ...hook, ...change }; onChange(next.url.trim() || next.shown ? next : null); };
  const writing = !hook.shown || replacing; const any = Boolean(hook.url.trim() || hook.shown);
  // Slack and Discord take their own message shape, and cannot check Trace's signature (docs/bots.md, section 17.3).
  const shape = webhookShape(hook.url.trim() || hook.shown || '');
  return <fieldset className="bot-list-field bot-send"><legend className={bare ? 'tr-sr-only' : undefined}>{legend}</legend>
    {!writing ? <div className="bot-send-saved"><span className="bot-send-label">Web address</span><code aria-label={`${legend} address`}>{hook.shown}</code>
      <button type="button" className="quiet-button small" onClick={() => { setTested(null); setReplacing(true); }}><Replace aria-hidden="true" />Replace address</button>
      <button type="button" className="quiet-button small" onClick={() => { setTested(null); onChange(null); }}>Remove</button></div>
      : <label className="ui-field">{hook.shown ? `New web address (now ${hook.shown})` : 'Web address'}<input aria-label={`${legend} address`} type="url" maxLength={MAX_WEBHOOK_URL} value={hook.url} placeholder="https://example.com/trace-hook" onChange={(e) => set({ url: e.target.value })} /></label>}
    {writing && hook.shown && <button type="button" className="quiet-button small bot-send-keep" onClick={() => { set({ url: '' }); setReplacing(false); }}>Keep the saved address</button>}
    {!any && fallback && <small className="ui-hint">Empty: its results go to the bot’s address, {fallback}.</small>}
    {any && <div className="task-form-pair">
      <label className="ui-field">What to send<select aria-label={`${legend} what to send`} value={hook.send} onChange={(e) => set({ send: e.target.value as SendPolicy })}>{SEND_POLICIES.map((policy) => <option key={policy} value={policy}>{SEND_WORDS[policy]}</option>)}</select></label>
      <label className="ui-check bot-handoff-pause"><input type="checkbox" checked={hook.local} onChange={(e) => set({ local: e.target.checked })} />Allow a local network address</label>
    </div>}
    {shape !== 'trace' && <small className="ui-hint" role="note">{SHAPE_WORDS[shape]} gets each result as a message ({shape === 'slack' ? <code>{'{ text }'}</code> : <code>{'{ content }'}</code>}), its words masked and labelled as usual. {SHAPE_WORDS[shape]} cannot check Trace’s signature, so anyone who has this address can post there: keep it secret.</small>}
    <small className="ui-hint">Use an https address. Trace keeps it encrypted and shows only its start. Quiet hours do not hold it; the same words go once in 20 hours, and at most 60 an hour.</small>
    <ForDevelopers><small className="ui-hint">{WEBHOOK_RULE} Each request is a JSON POST signed with a secret Trace makes for this address and shows once: <code>X-Trace-Signature: sha256=</code>HMAC-SHA256 of <code>timestamp.body</code>, with <code>X-Trace-Timestamp</code>.</small></ForDevelopers>
    {saved && <div className="bot-pick-actions">
      <button type="button" className="button secondary small" disabled={busy} onClick={() => void onTest().then(setTested)}><Send aria-hidden="true" />Send a test</button>
      <button type="button" className="quiet-button small" disabled={busy} onClick={onSecret}><KeyRound aria-hidden="true" />New secret</button>
      {tested && <small className={tested.ok ? 'ui-hint' : 'error-message'} role="status">{tested.text}</small>}</div>}
  </fieldset>;
}

/**
 * "Discord" in a bot's settings (docs/bots.md, sections 18 and 19): Post to Discord, then whether each finished run's whole
 * answer goes too and whether hand-offs to it are said; then talking to it from there: the switch (on with posting), the
 * level its turns from Discord run at (Ask or Allow edits, never Full access, and Ask while the bot's own level is Ask, or for Gemini CLI, with why) and
 * how long an approval waits there before it counts as No. Its channel once made (or why Trace turned it off), and Send a
 * test. Until Discord is connected, it says so and offers Connect Discord.
 */
export function BotDiscordField({ value, onChange, state, channel, note, saved, busy, onTest, onConnect, engine = 'claude', level = 'ask', bare = false }: { bare?: boolean; value: DiscordBotSettings | null; onChange: (value: DiscordBotSettings | null) => void; state?: DiscordState;
  /** Its channel's name once made, and why Trace turned Post to Discord off. */ channel: string | null; note: string | null; /** Saved as shown (a test goes to its channel). */ saved: boolean; busy: boolean; onTest: () => Promise<{ ok: boolean; text: string } | null>; onConnect: () => void;
  /** The bot's agent (a custom agent takes no messages from Discord, Gemini CLI at Ask only) and its chat's own level (Allow edits needs at least that). */ engine?: BotEngine['engine']; level?: BotLevel }) {
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null); const connected = state && state !== 'off';
  const set = (change: Partial<DiscordBotSettings>) => { setTested(null); onChange({ ...(value ?? {}), ...change }); };
  const talks = value?.talk !== false; const takes = takesDiscord(engine); const askOnly = discordCeiling(engine) === 'ask'; const editsAllowed = !askOnly && level !== 'ask';
  return <fieldset className="bot-list-field bot-discord"><legend className={bare ? 'tr-sr-only' : undefined}>Discord</legend>
    {!connected && <p className="ui-hint bot-discord-off">Connect Discord once, and each bot can post its news to a channel of its own in your server. <button type="button" className="button secondary small" onClick={onConnect}><MessagesSquare aria-hidden="true" />Connect Discord</button></p>}
    <label className="ui-check"><input type="checkbox" checked={Boolean(value)} onChange={(e) => { setTested(null); onChange(e.target.checked ? {} : null); }} />Post to Discord</label>
    {note && !value && <small className="error-message" role="status">{note}</small>}
    {value && <>
      <label className="ui-check"><input type="checkbox" checked={value.full === true} onChange={(e) => set({ full: e.target.checked })} />Also post each finished run’s whole answer</label>
      <small className="ui-hint bot-discord-stored">Alerts and answers are sent to Discord and stored by Discord, on its servers, so post whole answers only from bots whose work you are happy to keep there.</small>
      <label className="ui-check"><input type="checkbox" checked={value.handoffs === true} onChange={(e) => set({ handoffs: e.target.checked })} />Say when another bot hands it a job (↪ from …)</label>
      <small className="ui-hint">{saved && channel ? `It posts in #${channel}. ` : connected ? 'Its channel is made when you save, once an owner is paired. ' : ''}What its routines’ Tell me tells goes there too (Never: nothing). In quiet hours posts are silent rather than held. While Trace is closed, a short notice says when a routine failed, or finished with an answer to post; the rest comes when Trace opens. Mentions never ping anyone, and links show no preview.</small>
      <label className="ui-check"><input type="checkbox" checked={talks} onChange={(e) => set({ talk: e.target.checked })} />Talk to this bot from Discord</label>
      {talks && !takes && <small className="ui-hint">This agent’s permission levels are its own, so Trace cannot be sure that it asks before running commands, and sends it no messages from Discord. Commands such as run, pause and status work for this bot.</small>}
      {talks && takes && <>
        <div className="task-form-pair">
          <label className="ui-field">From Discord it may<select aria-label="Discord level" value={editsAllowed && value.level === 'edits' ? 'edits' : 'ask'} onChange={(e) => set({ level: e.target.value === 'edits' ? 'edits' : 'ask' })}><option value="ask">Ask before edits and commands</option><option value="edits" disabled={!editsAllowed}>Edit files, ask before commands</option></select></label>
          <label className="ui-field">An approval waits (minutes)<input type="number" aria-label="Discord approval wait" min={APPROVAL_MIN} max={APPROVAL_MAX} value={value.minutes ?? APPROVAL_MINUTES} onChange={(e) => set({ minutes: Math.round(Number(e.target.value)) })} onBlur={() => set({ minutes: approvalWait(value.minutes) })} /></label>
        </div>
        <label className="ui-check"><input type="checkbox" checked={value.live !== false} onChange={(e) => set({ live: e.target.checked })} />Show its reply while it writes</label>
        <small className="ui-hint">One message there is updated every few seconds, and becomes the reply. Off: the reply comes once it is whole.</small>
        <small className="ui-hint">{discordLevelWords(engine, editsAllowed && value.level === 'edits' ? 'edits' : 'ask')}. {askOnly ? 'Only Ask from Discord: above Ask, Gemini CLI follows its own permission settings, which Trace cannot set for a chat, so Trace cannot be sure that it asks before running commands.' : `Never Full access from Discord${editsAllowed ? '' : ', and Ask while its chat may only ask'}.`}</small>
        <small className="ui-hint">{engine === 'gemini' ? 'Your own Gemini CLI permission rules still apply, so a command they allow runs without asking.' : engine === 'codex' ? 'Your own Codex rules still apply, and so does what you allowed for the session in its chat in Trace, until that chat stops.' : 'While this is on, its whole chat (routines and your own messages in Trace too) runs without Trace’s safe commands, so npm test, builds and the like ask first. Your own allow rules in Claude Code’s settings still apply.'} Write in its channel and it answers there; its approvals come as Yes and No buttons, also for routines that run in its chat, and one nobody answers in time counts as No. Send help there for commands.</small>
      </>}
    </>}
    {saved && value && channel && <div className="bot-pick-actions"><button type="button" className="button secondary small" disabled={busy} onClick={() => void onTest().then(setTested)}><Send aria-hidden="true" />Send a test</button>
      {tested && <small className={tested.ok ? 'ui-hint' : 'error-message'} role="status">{tested.text}</small>}</div>}
  </fieldset>;
}
