import type { Objective, TeamOpsRequest } from '../../../shared/team-ops';
import { z } from 'zod';

const directory = z.string().min(1).max(4096);
const id = z.uuid();
export const goalOptions = z.object({
  objective: z.string().trim().min(3).max(3000),
  maxJobs: z.number().int().min(1).max(64), maxCalls: z.number().int().min(4).max(300),
  maxTokens: z.number().int().min(10000).max(5000000),
  maxUsd: z.number().min(0.01).max(100000).optional(), idleSeconds: z.number().int().min(10).max(300).optional(),
  mode: z.enum(['separate', 'combined', 'docker', 'remote', 'sandbox', 'e2b', 'vercel']).optional(),
  repairs: z.number().int().min(0).max(3).optional(), minutes: z.number().int().min(1).max(1440).optional(), network: z.boolean().optional(),
  edits: z.boolean(), draft: z.boolean(), accounts: z.array(id).max(10),
}).strict();
const profileName = z.string().trim().min(1).max(60);
const settings = goalOptions.omit({ objective: true, accounts: true, network: true, draft: true });
export const objectiveProfiles = z.array(z.object({ name: profileName, settings })).max(20);
export const teamOpsRequest: z.ZodType<TeamOpsRequest> = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bot-ops-profile'), directory, name: profileName, settings: settings.nullable() }).strict(),
  z.object({ action: z.literal('bot-ops'), directory, history: z.number().int().nonnegative().optional() }).strict(),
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
  files: z.array(z.string().max(320)).max(6).optional(), checks: z.array(text).max(100).optional(), review: text.optional(),
  started: count.optional(), finished: count.optional(),
});
const events = z.object({ at: count, message: text, job: count.optional() });
export const objectiveRecord: z.ZodType<Objective> = z.object({
  id, team: id, lead: id, directory, options: goalOptions, started: count, base: text, origin: text,
  state: z.enum(['running', 'paused', 'blocked', 'cancelled', 'done']), status: text,
  finalReview: z.object({ tree: text, approved: z.boolean(), reason: text }).optional(),
  costUsd: z.number().nonnegative().optional(), unpriced: z.boolean().optional(),
  slept: count.optional(), finished: count.optional(), snapshot: z.string().regex(/^[a-f0-9]{40,64}$/).optional(), endpoint: text.optional(),
  verification: z.array(z.object({ at: count, duration: count, tree: text, passed: z.boolean(), summary: text })).max(24).optional(),
  fixes: count.max(3).optional(),
  retryAt: count.optional(), waits: count.optional(), calls: count, tokens: count, retries: count, batch: count, jobs: z.array(objectiveJob).max(64),
  log: z.array(events).max(240), usage: z.record(id, count), profiles: z.record(id, id), roster: z.record(id, text),
});
