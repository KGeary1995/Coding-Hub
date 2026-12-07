import type { HubPreferences } from './hub';
import type { CLIEngine } from './types';

/**
 * The built-in engines the person uses on this computer (Settings → Agents, "Use Codex" and the others; each on unless
 * false; not synced). An engine switched off is not offered for new channels, Round Table seats, Accounts or the status
 * bar's plan limits, and Trace stops running its CLI for plan limits, suggested replies and version checks. Its channels
 * already open keep working until they are closed, and its history, usage and transcripts stay.
 */
export type EngineUse = Record<CLIEngine, boolean>;
export const BUILT_IN_ENGINES: readonly CLIEngine[] = ['claude', 'codex', 'gemini'];
export const ENGINE_PREFERENCE = { claude: 'useClaude', codex: 'useCodex', gemini: 'useGemini' } as const satisfies Record<CLIEngine, keyof HubPreferences>;
export const ENGINE_TITLE: Record<CLIEngine, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
export const ALL_ENGINES_ON: EngineUse = { claude: true, codex: true, gemini: true };

export function enginesInUse(saved?: Partial<Pick<HubPreferences, 'useClaude' | 'useCodex' | 'useGemini'>> | null): EngineUse {
  return { claude: saved?.useClaude !== false, codex: saved?.useCodex !== false, gemini: saved?.useGemini !== false };
}
/** Whether this engine is offered: a built-in one only when it is on; a shell or custom agent always. */
export const engineOffered = (use: EngineUse, engine: string) => !(BUILT_IN_ENGINES as readonly string[]).includes(engine) || use[engine as CLIEngine];
/** Why a phone, a linked computer or a plugin may not add a channel of this engine here (+ Channel, or a resumed conversation); null when it may. */
export const engineOffRefusal = (use: EngineUse, engine: string) => engineOffered(use, engine) ? null : `${ENGINE_TITLE[engine as CLIEngine]} is switched off on this computer. Turn it on in Settings → Agents to add its channels.`;
/** What a channel of a switched-off engine says, on its tile and in its settings. */
export const engineOffNote = (engine: CLIEngine) => `${ENGINE_TITLE[engine]} is switched off in Settings → Agents. This channel keeps working until you close it.`;
