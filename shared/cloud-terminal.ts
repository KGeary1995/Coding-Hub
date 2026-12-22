import { z } from 'zod';

/** One explicit desktop launch. Never part of a saved channel, routine, restart or sync record. */
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const text = z.string().trim().min(1).max(1000).regex(/^[^-\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069][^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/);
export const cloudTerminalSchema = z.discriminatedUnion('engine', [
  z.object({ engine: z.literal('claude'), action: z.literal('create'), task: text.refine(value => !/^(?:session_|https?:)/i.test(value)) }).strict(),
  z.object({ engine: z.literal('codex'), environment: id.optional(), session: z.uuid().optional() }).strict().refine(value => !value.session || !value.environment),
  z.object({ engine: z.literal('gemini'), project: text.max(128).optional(), session: id.optional(), newProject: z.literal(true).optional() }).strict()
    .refine(value => !value.newProject || (!value.project && !value.session)),
]).or(z.object({ engine: z.literal('claude'), action: z.literal('attach'), session: z.string().regex(/^session_[a-zA-Z0-9_-]{1,120}$/) }).strict());

export type CloudTerminal = z.infer<typeof cloudTerminalSchema>;

export function cloudDestination(cloud: CloudTerminal): string {
  if (cloud.engine === 'claude') return cloud.action === 'attach' ? 'Session ' + cloud.session : 'New task\n' + cloud.task;
  if (cloud.engine === 'codex') return cloud.session ? 'Session ' + cloud.session : 'Environment ' + (cloud.environment || 'chosen by Codex');
  if (cloud.newProject) return 'New remote project named after the local folder\nNew conversation';
  return ['Project ' + (cloud.project || 'chosen by Antigravity'), cloud.session ? 'Conversation ' + cloud.session : 'New conversation'].join('\n');
}
