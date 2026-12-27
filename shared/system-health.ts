/**
 * What this computer is using, for the System health page (docs/reference.md). Sizes are megabytes of 1,048,576 bytes, as
 * Activity Monitor and Task Manager count them; a null is something the computer did not say, never a zero.
 */
export type HealthRange = 'live' | 'hour' | 'day';
/** fine; busy: little is free and nothing is slowed down yet; low: the computer is short of memory. */
export type HealthLevel = 'fine' | 'busy' | 'low';
export interface HealthPoint { at: number; memory: number | null; cpu: number | null; gpu: number | null; vram: number | null }
/** One thing that runs: a channel or a bot's chat with everything it started, a program that runs models here, or Trace itself. */
export interface HealthUse { id: string; kind: 'channel' | 'model' | 'trace'; name: string; engine?: 'claude' | 'codex' | 'gemini' | 'shell' | 'custom'; sessionId?: string; memory: number; cpu: number | null }
/** `shared`: the graphics chip uses the computer's own memory (every Mac Trace runs on), so there is no total of its own. */
export interface HealthGraphics { name: string | null; percent: number | null; used: number | null; total: number | null; shared: boolean; celsius: number | null }
/** `low`: memory was short then; null when nothing was measured at that time. */
export interface HealthFreeze { at: string; ms: number | null; low: boolean | null }
export interface SystemHealth {
  platform: 'mac' | 'windows' | 'other'; at: number; level: HealthLevel; cores: number;
  memory: { used: number | null; total: number; swap: number | null }; cpu: number | null; graphics: HealthGraphics | null;
  /** The computer holds its processor back because it is hot; null when it does not say. */
  slowedByHeat: boolean | null; disk: { free: number; total: number } | null;
  uses: HealthUse[]; points: HealthPoint[]; freezes: HealthFreeze[];
}
/** How far back each range goes, and the longest gap its line bridges: a longer one is a computer that slept. */
export const HEALTH_RANGES: Record<HealthRange, { ms: number; every: number; gap: number }> = {
  live: { ms: 120_000, every: 0, gap: 40_000 }, hour: { ms: 3_600_000, every: 25_000, gap: 95_000 }, day: { ms: 86_400_000, every: 290_000, gap: 900_000 },
};
