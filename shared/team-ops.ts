export type ManagedProvider = 'e2b' | 'vercel';
export type ObjectiveMode = 'separate' | 'combined' | 'docker' | 'remote' | 'sandbox' | ManagedProvider;
export const managedMode = (mode?: ObjectiveMode): mode is ManagedProvider => mode === 'e2b' || mode === 'vercel';
export const verifiedMode = (mode?: ObjectiveMode) => mode === 'docker' || mode === 'remote' || managedMode(mode);
export interface ObjectiveCheck {
  at: number; duration: number; tree: string; passed: boolean; summary: string;
}
export interface GoalOptions {
  maxUsd?: number; idleSeconds?: number;
  mode?: ObjectiveMode; repairs?: number; minutes?: number; network?: boolean;
  objective: string; maxJobs: number; maxCalls: number; maxTokens: number;
  edits: boolean; draft: boolean; accounts: string[];
}
export type ObjectiveProfile = Pick<GoalOptions, 'maxCalls' | 'maxJobs' | 'maxTokens' | 'mode' | 'minutes' | 'idleSeconds' | 'repairs' | 'maxUsd' | 'edits'>;
export type TeamOpsRequest =
  | { action: 'bot-ops-profile'; directory: string; name: string; settings: ObjectiveProfile | null }
  | { action: 'bot-ops'; directory: string; history?: number }
  | { action: 'bot-ops-start'; directory: string; options: GoalOptions }
  | { action: 'bot-ops-control'; directory: string; id: string; command: 'pause' | 'resume' | 'cancel' };

export interface ObjectiveJob {
  title: string; assignment: string; candidates: string[]; after: number[]; edit: boolean;
  state: 'waiting' | 'running' | 'blocked' | 'done'; worker?: string; reason: string; result: string;
  files?: string[]; checks?: string[]; review?: string;
  tries: number; evidence: string; steps: number; started?: number; finished?: number;
  tree?: { id: string; directory: string; branch: string }; delivery?: 'writing' | 'sending'; link?: string;
}
export interface Objective {
  id: string; team: string; lead: string; directory: string; options: GoalOptions; started: number; base: string; origin: string;
  state: 'running' | 'paused' | 'blocked' | 'cancelled' | 'done'; status: string;
  finalReview?: { tree: string; approved: boolean; reason: string };
  costUsd?: number; unpriced?: boolean;
  /** Milliseconds of its time the computer slept with Trace open, as last saved: its Minutes leave them out. */
  slept?: number;
  finished?: number; snapshot?: string; endpoint?: string; verification?: ObjectiveCheck[]; fixes?: number;
  retryAt?: number; waits?: number; calls: number; tokens: number; retries: number; batch: number; jobs: ObjectiveJob[];
  log: { at: number; message: string; job?: number }[]; usage: Record<string, number>;
  profiles: Record<string, string>; roster: Record<string, string>;
}
export interface ResourceRow { name: string; cpu?: number; memory?: number; tokens?: number; update?: string; status?: string }
export interface TeamDiagnostics {
  resources: ResourceRow[]; stalls: { time: string; event: string }[]; holds: string[];
}
export type ObjectiveReport = Omit<Objective, 'jobs' | 'roster' | 'profiles' | 'endpoint'> & { jobs: Omit<ObjectiveJob, 'evidence'>[] };
export interface TeamOpsView extends TeamDiagnostics {
  goal: ObjectiveReport | null;
  presets?: { name: string; settings: ObjectiveProfile }[];
  history?: { count: number; run: ObjectiveReport | null };
  accounts: { id: string; name: string; provider: string }[];
  queue: { name: string; state: string; at: string; job: string }[];
}
