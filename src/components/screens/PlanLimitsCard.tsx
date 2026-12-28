import { CircleAlert, Gauge, Info, RefreshCw } from 'lucide-react';
import { limitLevel, refreshPlanLimits, resetText, usePlanLimits } from '../../state/plan-limits-store';
import { PLAN_NAME, distinctAccounts, readingTime } from '../../../shared/plan-limits';
import { useWorkspaceStore } from '../../state/workspace-store';

/** What to try when a limit check failed: the CLI answers the check, so it must be installed and signed in. */
const CLI_NAME: Record<keyof typeof PLAN_NAME, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', hermes: 'Hermes Agent' };
/**
 * A check that failed is a warning, not danger: nothing the person did is wrong, and nothing is lost; the check could not be
 * read, and the line under it says what to try (audit F16; until 1.73 it was red). A fact about the account is information.
 */
export const limitTone = (failed: boolean) => failed ? 'warning' : 'info';
export const limitAdvice = (engine: keyof typeof PLAN_NAME) => `Check that ${CLI_NAME[engine]} is installed and signed in, then press Check now.`;
import { LevelMeter } from '../LevelMeter';

/** Every account's subscription limits, as level meters (green, orange from 75%, red from 90%): Claude's session and weekly limits, and Codex's. */
export function PlanLimitsCard() {
  // Each login once, as the status bar and the alerts count it: the default sign-in signed in to a profile's account
  // (Personal, say) reported the same limits as that profile, and both showed as "Claude · Personal".
  const { limits: all, loading, stale } = usePlanLimits(); const limits = distinctAccounts(all);
  // When the latest check was: a kept reading's time is an earlier one's, said beside it.
  const checked = limits.find((item) => !item.kept);
  return <section className="ui-card tr-plan-limits" aria-labelledby="plan-limits-title">
    <div className="ui-card-head"><Gauge aria-hidden="true" /><h2 id="plan-limits-title">Plan limits</h2><span className="ui-caption">From each agent · no tokens used{checked ? ` · checked ${new Date(checked.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}{stale ? ' · the last check failed' : ''}</span>
      <div className="ui-card-actions"><button className="button secondary small" onClick={() => void refreshPlanLimits(true)} disabled={loading}><RefreshCw className={loading ? 'spin' : ''} />Check now</button></div></div>
    {!limits.length && (loading ? <p className="ui-caption tr-plan-checking"><RefreshCw className="spin" aria-hidden="true" />Checking…</p> : <div className="ui-empty"><Gauge aria-hidden="true" /><h3>No limits to show</h3><p>No Claude Code, Codex, Gemini or Hermes found to check.</p></div>)}
    <div className="tr-plan-accounts">{limits.map((item) => <div key={`${item.engine}-${item.account}`} className={`tr-plan-account${item.kept ? ' kept' : ''}`}>
      <h3><i className={`tr-engine-square ${item.engine}`} aria-hidden="true" />{PLAN_NAME[item.engine]}{item.account !== 'Default' ? ` · ${item.account}` : item.signedInAs ? ` · ${item.signedInAs}` : ''}{item.plan ? <span className="ui-badge neutral">{item.plan}</span> : null}</h3>
      {/* Credit left (Nous Portal's, docs/hermes.md) is dollars, never a meter: a top-up has no cap to measure it against. */}
      {item.credit && <p className="ui-caption tr-plan-credit"><span className="tnum">{item.credit}</span> credit left</p>}
      {/* An earlier reading the latest check could not read (keptReading): said, with when it was read, and dimmed. */}
      {item.kept && <p className="ui-caption">As of {readingTime(item.checkedAt)}, the last reading: {item.kept}</p>}
      {item.note && <p className="ui-banner info"><Info aria-hidden="true" /><span>{item.note}</span></p>}
      {item.error ? <><p className={`ui-banner ${limitTone(item.failed === true)}`}>{item.failed === true ? <CircleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}<span>{item.error}</span></p>{item.failed === true && <p className="ui-hint tr-plan-advice">{limitAdvice(item.engine)} <button type="button" className="quiet-button small" onClick={() => useWorkspaceStore.getState().setView('accounts')}>Open Accounts</button></p>}</> : item.windows.map((window, index) => <div key={`${index}:${window.label}`} className={`tr-plan-window ${limitLevel(window.usedPercent)}`}>
        <span className="tr-plan-label">{window.label}</span>
        <LevelMeter percent={window.usedPercent} segments={20} label={`${window.label} used`} />
        <span className="tnum">{Math.round(window.usedPercent)}%</span>
        <span className="ui-caption">{resetText(window) ? `resets ${resetText(window)}` : ''}</span>
      </div>)}
    </div>)}</div>
  </section>;
}
