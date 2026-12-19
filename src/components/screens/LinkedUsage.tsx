import type { LinkedComputer, RemoteUsage } from '../../../shared/remote';
import { elsewhereTotal } from '../../../shared/hub';
import { PLAN_NAME, readingTime } from '../../../shared/plan-limits';
import { LevelMeter } from '../LevelMeter';
import { resetText } from '../../../phone/state';
import { withNextStep } from '../../../phone/screens';
import { LinkedPanel } from './LinkedPanel';

const compact = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
type Limit = RemoteUsage['limits'][number];
/** Why a reading has no windows: a failed check in the danger colour, a fact quietly; an earlier reading standing in is dated. */
function LimitNote({ limit }: { limit: Limit }) {
  if (limit.kept && limit.checkedAt) return <p className="muted">As of {readingTime(limit.checkedAt)}, the last reading: {limit.kept}</p>;
  if (!limit.error) return null;
  return <p className={limit.failed === true ? 'error-message' : 'muted'}>{limit.failed === true ? withNextStep(limit.error, 'Refresh to try again, or check the agent on that computer.') : limit.error}</p>;
}
/** The usage the phone shows (its Usage screen), for another computer: today's tokens and cost, by agent and by computer, the daily budget, and each plan's limits. */
export function UsageView({ computer, usage }: { computer: LinkedComputer; usage: RemoteUsage }) {
  const gemini = usage.tokens.gemini ?? 0; const hermes = usage.tokens.hermes ?? 0; const here = usage.tokens.claude + usage.tokens.codex + gemini + hermes;
  const others = usage.others ?? []; const elsewhere = elsewhereTotal(others); const total = here + elsewhere.tokens;
  const cost = usage.cost === null ? elsewhere.cost : usage.cost + (elsewhere.cost ?? 0);
  const budgetShare = usage.budget?.tokens ? total / usage.budget.tokens : usage.budget?.dollars && cost !== null ? cost / usage.budget.dollars : null;
  return <>
    <div className="ui-card"><div className="ui-card-head"><h3>Today on {computer.name}</h3></div>
      <p className="linked-usage-total"><strong>{compact(total)}</strong> tokens{cost !== null && <> · <strong>${cost.toFixed(2)}</strong></>}</p>
      {others.length > 0 && <p className="muted">By computer: {computer.name} {compact(here)}{others.map((item) => `, ${item.machine} ${compact(item.tokens)}`).join('')}</p>}
      <p className="muted">{others.length > 0 ? `${computer.name} by agent` : 'By agent'}: Claude {compact(usage.tokens.claude)}, Codex {compact(usage.tokens.codex)}{gemini > 0 && `, Gemini ${compact(gemini)}`}{hermes > 0 && `, Hermes ${compact(hermes)}`}{!usage.complete && ' · still reading logs'}</p>
      {budgetShare !== null && <div className="linked-usage-meter"><span>Daily budget{usage.budget?.dollars ? ` of $${usage.budget.dollars}` : usage.budget?.tokens ? ` of ${compact(usage.budget.tokens)} tokens` : ''}: <strong>{Math.round(budgetShare * 100)}%</strong></span><LevelMeter percent={budgetShare * 100} segments={20} label={`Daily budget ${Math.round(budgetShare * 100)}% used`} /></div>}</div>
    <div className="ui-card"><div className="ui-card-head"><h3>Plan limits</h3></div>
      {!usage.limits.length && <p className="muted">None yet. They show once an agent on {computer.name} reports them.</p>}
      {usage.limits.map((limit) => <div key={`${limit.engine}-${limit.account}`} className="linked-usage-limit">
        <p><strong>{PLAN_NAME[limit.engine]}{limit.account !== 'Default' ? ` · ${limit.account}` : limit.signedInAs ? ` · ${limit.signedInAs}` : ''}</strong>{limit.plan && <span className="ui-badge">{limit.plan}</span>}</p>
        <LimitNote limit={limit} />
        {limit.windows.map((window) => <div key={window.label} className="linked-usage-meter"><span>{window.label}{window.resets ? ` · ${resetText(window.resets)}` : ''}: <strong>{Math.round(window.usedPercent)}%</strong></span><LevelMeter percent={window.usedPercent} segments={20} label={`${window.label} ${Math.round(window.usedPercent)}% used`} /></div>)}
      </div>)}</div>
  </>;
}
export function LinkedUsage({ computer, onChannels }: { computer: LinkedComputer; onChannels: () => void }) {
  return <LinkedPanel<RemoteUsage> computer={computer} title="Usage" request={(id) => ({ action: 'linked-usage', id })} onChannels={onChannels}>{(usage) => <UsageView computer={computer} usage={usage} />}</LinkedPanel>;
}
