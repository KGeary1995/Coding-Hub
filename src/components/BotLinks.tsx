import type { BotEngine } from '../../shared/bots';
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
      </>}
      <small className="ui-hint">A job runs as this bot’s own run: at what its routines may do, within its runs a day, one at a time. A job from a run that read GitHub or a webhook is marked as outside text. At most {MAX_CHAIN_STEPS} bots in a row; a bot that hands off 20 jobs in 5 minutes waits 10 minutes. Pause all stops them.</small>
    </>}
  </fieldset>;
}
