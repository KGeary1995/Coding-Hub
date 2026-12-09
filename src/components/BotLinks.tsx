import { useState } from 'react';
import { KeyRound, Send } from 'lucide-react';
import type { BotEngine } from '../../shared/bots';
import { MAX_WEBHOOK_URL, SEND_POLICIES, SEND_WORDS, WEBHOOK_RULE, type SendPolicy, type WebhookInput } from '../../shared/bot-webhook';
import { MAX_CHAIN_STEPS, MAX_HANDOFF_INSTRUCTION, NO_HANDOFF, type HandoffSettings, type HandoffTarget } from '../../shared/bot-handoff';

const TARGETS: Record<HandoffTarget, string> = { chat: 'In its chat', fresh: 'On its own, then reports in its chat' };

/**
 * "Jobs from other bots" in a bot's settings (docs/bots.md, section 16): which bots may hand it work, what it does with a
 * job and where the job runs. Off (accepts from no one) until a bot is ticked. A Gemini CLI bot has no chat and no run on
 * its own, so it takes none.
 */
export function BotHandoffField({ id, engine, bots, value, onChange }: { id?: string; engine: BotEngine['engine']; bots: { id: string; name: string }[]; value: HandoffSettings | null; onChange: (value: HandoffSettings) => void }) {
  const settings = value ?? NO_HANDOFF(); const others = bots.filter((bot) => bot.id !== id);
  if (engine === 'gemini') return <fieldset className="bot-list-field"><legend>Jobs from other bots</legend><small className="ui-hint">A Gemini CLI bot runs only tasks, so other bots cannot hand it work.</small></fieldset>;
  const set = (change: Partial<HandoffSettings>) => onChange({ ...settings, ...change });
  return <fieldset className="bot-list-field bot-handoff"><legend>Jobs from other bots</legend>
    {!others.length ? <small className="ui-hint">Add another bot first. Then it can hand this bot work by ending a run with a Handoff line.</small> : <>
      <fieldset className="scheduled-job-days"><legend>Bots that may hand it work</legend>
        {others.map((bot) => <label key={bot.id} className="ui-check"><input type="checkbox" checked={settings.acceptsFrom.includes(bot.id)} onChange={(e) => set({ acceptsFrom: e.target.checked ? [...settings.acceptsFrom, bot.id] : settings.acceptsFrom.filter((item) => item !== bot.id) })} />{bot.name}</label>)}</fieldset>
      {settings.acceptsFrom.length > 0 && <>
        <label className="ui-field">What it should do with a job<textarea aria-label="Handoff instruction" rows={3} maxLength={MAX_HANDOFF_INSTRUCTION} value={settings.instruction} onChange={(e) => set({ instruction: e.target.value })} placeholder="For example: Review the pull request it names and list what to fix. Never push or merge." /></label>
        <div className="task-form-pair">
          <label className="ui-field">Where a job runs<select aria-label="Handoff target" value={engine === 'custom' ? 'chat' : settings.target} disabled={engine === 'custom'} onChange={(e) => set({ target: e.target.value as HandoffTarget })}>{(Object.keys(TARGETS) as HandoffTarget[]).filter((target) => engine !== 'custom' || target === 'chat').map((target) => <option key={target} value={target}>{TARGETS[target]}</option>)}</select></label>
          <label className="ui-check bot-handoff-pause"><input type="checkbox" checked={settings.paused} onChange={(e) => set({ paused: e.target.checked })} />Paused</label>
        </div>
        <label className="ui-check"><input type="checkbox" checked={settings.acceptsOutside === true} onChange={(e) => set({ acceptsOutside: e.target.checked })} />Take jobs from runs that read outside text</label>
        <small className="ui-hint">Off: a job from a run that read a GitHub issue, a comment or a webhook is refused, so outside words never reach what this bot may do. On: it is taken, marked as outside text.</small>
      </>}
      <small className="ui-hint">A job runs as this bot’s own run: at what its routines may do, within its runs a day, one at a time. A job from a run that read GitHub or a webhook is marked as outside text. At most {MAX_CHAIN_STEPS} bots in a row; a bot that hands off 20 jobs in 5 minutes waits 10 minutes. Pause all stops them.</small>
    </>}
  </fieldset>;
}

/**
 * "Also send results to" (a routine) or "Send results to a web address" (a bot, for its routines that have none of their
 * own): the address, what goes there, and whether a local network address is allowed (docs/bots.md, section 17). Once
 * saved: Send a test, and New secret, whose secret is shown once.
 */
export function BotSendField({ legend, value, onChange, saved, fallback, busy, onTest, onSecret }: { legend: string; value: WebhookInput | null; onChange: (value: WebhookInput | null) => void; /** The address is saved as shown (a test and a new secret go to it). */ saved: boolean;
  /** For a routine: the bot's address, used while it has none of its own. */ fallback?: string; busy: boolean; onTest: () => Promise<{ ok: boolean; text: string } | null>; onSecret: () => void }) {
  const hook = value ?? { url: '', send: 'important' as SendPolicy, local: false }; const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (change: Partial<WebhookInput>) => { setTested(null); const next = { ...hook, ...change }; onChange(next.url.trim() ? next : null); };
  return <fieldset className="bot-list-field bot-send"><legend>{legend}</legend>
    <label className="ui-field">Web address<input aria-label={`${legend} address`} type="url" maxLength={MAX_WEBHOOK_URL} value={hook.url} placeholder="https://example.com/trace-hook" onChange={(e) => set({ url: e.target.value })} /></label>
    {!hook.url.trim() && fallback && <small className="ui-hint">Empty: its results go to the bot’s address, {fallback}.</small>}
    {hook.url.trim() && <div className="task-form-pair">
      <label className="ui-field">What to send<select aria-label={`${legend} what to send`} value={hook.send} onChange={(e) => set({ send: e.target.value as SendPolicy })}>{SEND_POLICIES.map((policy) => <option key={policy} value={policy}>{SEND_WORDS[policy]}</option>)}</select></label>
      <label className="ui-check bot-handoff-pause"><input type="checkbox" checked={hook.local} onChange={(e) => set({ local: e.target.checked })} />Allow a local network address</label>
    </div>}
    <small className="ui-hint">{WEBHOOK_RULE} Each request is a JSON POST signed with a secret Trace makes for this address and shows once: <code>X-Trace-Signature: sha256=</code>HMAC-SHA256 of <code>timestamp.body</code>, with <code>X-Trace-Timestamp</code>. Quiet hours do not hold it; the same words go once in 20 hours, and at most 60 an hour.</small>
    {saved && <div className="bot-pick-actions">
      <button type="button" className="button secondary small" disabled={busy} onClick={() => void onTest().then(setTested)}><Send aria-hidden="true" />Send a test</button>
      <button type="button" className="quiet-button small" disabled={busy} onClick={onSecret}><KeyRound aria-hidden="true" />New secret</button>
      {tested && <small className={tested.ok ? 'ui-hint' : 'error-message'} role="status">{tested.text}</small>}</div>}
  </fieldset>;
}
