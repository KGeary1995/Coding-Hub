import { create } from 'zustand';
import type { LimitWindow, PlanLimits } from '../../shared/plan-limits';
import { workbench } from '../runtime/workbench';
import { useAgentStore } from './agent-store';
import { HERMES_ID } from '../../shared/hermes';

/**
 * The usage limits last read from the CLIs (see PlanLimitsService), for the status bar and Usage. `stale`: the last
 * refresh did not come back, so `limits` are an earlier reading's and are shown as such.
 */
export const usePlanLimits = create<{ limits: PlanLimits[]; loading: boolean; stale: boolean }>(() => ({ limits: [], loading: false, stale: false }));

/**
 * Whether Hermes' agent is on, as the window's agent list says. Unknown (not read yet, or its read failed) follows the
 * host, which shows Hermes only while it is on (PlanLimitsService.current).
 */
export const hermesAgentOn = (state: Pick<ReturnType<typeof useAgentStore.getState>, 'agents' | 'loaded' | 'error'>) => !state.loaded || Boolean(state.error) || state.agents.some((agent) => agent.id === HERMES_ID && agent.active);
/** The readings as every view shows them: without Hermes' while its agent is off, so the bar, Usage and Settings agree. */
export function setPlanLimits(limits: PlanLimits[]) { usePlanLimits.setState({ limits: hermesAgentOn(useAgentStore.getState()) ? limits : limits.filter((item) => item.engine !== 'hermes') }); }
// Switched off in Settings → Agents: Hermes' readings leave every view at once, before the host's next check.
useAgentStore.subscribe((state) => { if (!hermesAgentOn(state) && usePlanLimits.getState().limits.some((item) => item.engine === 'hermes')) setPlanLimits(usePlanLimits.getState().limits); });

export async function refreshPlanLimits(force = false) {
  if (usePlanLimits.getState().loading) return;
  usePlanLimits.setState({ loading: true });
  try { setPlanLimits(await workbench<PlanLimits[]>({ action: 'plan-limits', force })); usePlanLimits.setState({ stale: false }); }
  catch { /* Kept as it was, and marked: the percentages are no longer current. */ usePlanLimits.setState({ stale: true }); }
  finally { usePlanLimits.setState({ loading: false }); }
}

/**
 * When a window resets, in the person's words: "in 3 h", "Oct 31, 8:00 AM", or as the CLI said it. Only ISO times are
 * read as times (as alerts.ts does): Date.parse takes "Nov 4" as 2001. A reset already past says nothing until the next reading.
 */
export function resetText(window: LimitWindow, now = Date.now()) {
  if (!window.resets) return null;
  const at = /^\d{4}-/.test(window.resets) ? Date.parse(window.resets) : NaN; if (Number.isNaN(at)) return window.resets;
  if (at <= now) return null;
  const minutes = Math.round((at - now) / 60000);
  if (minutes < 60) return `in ${Math.max(1, minutes)} min`;
  if (minutes < 24 * 60) return `in ${Math.round(minutes / 60)} h`;
  return new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export { limitLevel } from '../../shared/plan-limits';
