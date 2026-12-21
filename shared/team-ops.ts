export interface GoalOptions {
  objective: string; maxJobs: number; maxCalls: number; maxTokens: number;
  edits: boolean; draft: boolean; accounts: string[];
}
export type TeamOpsRequest =
  | { action: 'bot-ops'; directory: string }
  | { action: 'bot-ops-start'; directory: string; options: GoalOptions }
  | { action: 'bot-ops-control'; directory: string; id: string; command: 'pause' | 'resume' | 'cancel' };

export interface ObjectiveJob {
  title: string; assignment: string; candidates: string[]; after: number[]; edit: boolean;
  state: 'waiting' | 'running' | 'blocked' | 'done'; worker?: string; reason: string; result: string;
  tries: number; evidence: string; steps: number; started?: number; finished?: number;
  tree?: { id: string; directory: string; branch: string }; delivery?: 'writing' | 'sending'; link?: string;
}
export interface Objective {
  id: string; team: string; lead: string; directory: string; options: GoalOptions; started: number; base: string; origin: string;
  state: 'running' | 'paused' | 'blocked' | 'cancelled' | 'done'; status: string;
  retryAt?: number; waits?: number; calls: number; tokens: number; retries: number; batch: number; jobs: ObjectiveJob[];
  log: { at: number; message: string; job?: number }[]; usage: Record<string, number>;
  profiles: Record<string, string>; roster: Record<string, string>;
}
export interface ResourceRow { name: string; cpu?: number; memory?: number; tokens?: number; update?: string; status?: string }
export interface TeamDiagnostics {
  resources: ResourceRow[]; stalls: { time: string; event: string }[]; holds: string[];
}
export interface TeamOpsView extends TeamDiagnostics {
  goal: Omit<Objective, 'jobs' | 'roster'> & { jobs: Omit<ObjectiveJob, 'evidence'>[] } | null;
  accounts: { id: string; name: string; provider: string }[];
  queue: { name: string; state: string; at: string; job: string }[];
}
