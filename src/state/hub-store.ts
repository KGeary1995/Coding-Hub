import { create } from 'zustand';
import type { UsageRecord, HubPreferences, HubRequest, HubResponse } from '../../shared/hub';
import { DEFAULT_PREFERENCES, newTokens } from '../../shared/hub';
import { CLAUDE_MODELS } from '../../shared/model-name';
import { PRICES_AS_OF } from '../../shared/model-prices';
export const useHubStore = create<{ /** The price list's date and Claude Code's models in use (built in until the host says otherwise). */ catalog: { asOf: string; claudeModels: string[] }; usage: UsageRecord[]; preferences: HubPreferences; /** The saved preferences have arrived (until then `preferences` are the defaults). */ preferencesLoaded: boolean; /** The saved preferences as Trace started with them: a setting that needs a restart (terminal WebGL) says so while it differs. */ startedWith: HubPreferences | null; /** Whether the window is on the computer's own screen (Display.internal, from the host; terminalFont); null until it says, or where Electron cannot tell. */ builtInScreen: boolean | null; setUsage: (usage: UsageRecord[]) => void; upsert: (usage: UsageRecord) => void; setPreferences: (preferences: HubPreferences) => void }>((set) => ({
  catalog: { asOf: PRICES_AS_OF, claudeModels: [...CLAUDE_MODELS] }, usage: [], preferences: DEFAULT_PREFERENCES, preferencesLoaded: false, startedWith: null, builtInScreen: null,
  setUsage: (usage) => set({ usage }), upsert: (usage) => set((state) => ({ usage: [usage, ...state.usage.filter((s) => s.runId !== usage.runId)] })), setPreferences: (preferences) => set((state) => ({ preferences, preferencesLoaded: true, startedWith: state.startedWith ?? preferences })),
}));
export async function hubCall<T extends HubResponse>(request: HubRequest): Promise<T> {
  if (!window.codingHub) throw new Error('This feature requires the desktop host.');
  // The host's error code goes with the message, for a caller that acts on it (MEMORY_PARTIAL, INVALID_HUB_REQUEST).
  const result = await window.codingHub.hub(request); if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code }); return result.value as T;
}
/**
 * Saves only these settings, on top of the host's saved ones, and shows the result. The window's copy can be a minute
 * old, and saving all of it put back settings changed meanwhile (synced from another computer, the Drive folder moved).
 */
export async function updatePreferences(changes: Partial<HubPreferences>, unset: (keyof HubPreferences)[] = []): Promise<HubPreferences> {
  const saved = await hubCall<HubPreferences>({ action: 'update-preferences', changes, ...(unset.length ? { unset } : {}) });
  useHubStore.getState().setPreferences(saved); return saved;
}
/** The settings `after` changes from `before`: new values, and the optional ones it leaves out (unset). */
export function preferenceChanges(before: HubPreferences, after: HubPreferences): { changes: Partial<HubPreferences>; unset: (keyof HubPreferences)[] } {
  const changes: Record<string, unknown> = {}; const unset: (keyof HubPreferences)[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof HubPreferences>) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    if (after[key] === undefined) unset.push(key); else changes[key] = after[key];
  }
  return { changes: changes as Partial<HubPreferences>, unset };
}
/** New tokens (see newTokens in shared/hub): input outside the cache, plus output. */
export const tokens = (u: UsageRecord) => newTokens(u);
export const formatNumber = (n: number) => new Intl.NumberFormat(undefined, { notation: n > 100000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);
export const dollars = (cost: number | null) => cost === null ? '—' : '$' + cost.toFixed(cost < 0.01 ? 4 : 2);
