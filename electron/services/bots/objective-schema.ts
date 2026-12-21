import type { Objective, TeamOpsRequest } from '../../../shared/team-ops';
import { z } from 'zod';

const directory = z.string().min(1).max(4096);
const id = z.uuid();
export const goalOptions = z.object({
  objective: z.string().trim().min(3).max(3000),
  maxJobs: z.number().int().min(1).max(64), maxCalls: z.number().int().min(4).max(300),
  maxTokens: z.number().int().min(10000).max(5000000),
  edits: z.boolean(), draft: z.boolean(), accounts: z.array(id).max(10),
}).strict();
export const teamOpsRequest: z.ZodType<TeamOpsRequest> = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bot-ops'), directory }).strict(),
  z.object({ action: z.literal('bot-ops-start'), directory, options: goalOptions }).strict(),
  z.object({ action: z.literal('bot-ops-control'), directory, id, command: z.enum(['pause', 'resume', 'cancel']) }).strict(),
]);

const text = z.string().max(4096);
const count = z.number().int().nonnegative();
export const objectiveJob = z.object({
  title: z.string().min(1).max(160), assignment: z.string().min(1).max(1200), candidates: z.array(id).min(1).max(12),
  after: z.array(count).max(8), edit: z.boolean(),
  state: z.enum(['waiting', 'running', 'blocked', 'done']), worker: id.optional(), reason: text, result: text, tries: count,
  evidence: z.string().max(24000), steps: count,
  tree: z.object({ id, directory, branch: z.string().regex(/^coding-hub\/[a-f0-9-]{36}$/) }).optional(),
  delivery: z.enum(['writing', 'sending']).optional(), link: text.optional(),
  started: count.optional(), finished: count.optional(),
});
const events = z.object({ at: count, message: text, job: count.optional() });
export const objectiveRecord: z.ZodType<Objective> = z.object({
  id, team: id, lead: id, directory, options: goalOptions, started: count, base: text, origin: text,
  state: z.enum(['running', 'paused', 'blocked', 'cancelled', 'done']), status: text,
  retryAt: count.optional(), waits: count.optional(), calls: count, tokens: count, retries: count, batch: count, jobs: z.array(objectiveJob).max(64),
  log: z.array(events).max(240), usage: z.record(id, count), profiles: z.record(id, id), roster: z.record(id, text),
});
