import { z } from 'zod';

/** One explicit desktop launch. Never part of a saved channel, routine, restart or sync record. */
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const text = z.string().trim().min(1).max(1000).regex(/^[^-\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069][^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/);
const codexTask = z.discriminatedUnion('job', [
  z.object({ engine: z.literal('codex'), job: z.literal('browse') }).strict(),
  z.object({ engine: z.literal('codex'), job: z.literal('exec'), environment: id, task: text }).strict(),
  z.object({ engine: z.literal('codex'), job: z.enum(['status', 'diff']), session: id }).strict(),
]);
export const cloudTerminalSchema = z.discriminatedUnion('engine', [
  z.object({ engine: z.literal('claude'), action: z.literal('create'), task: text.refine(value => !/^(?:session_|https?:)/i.test(value)) }).strict(),
  z.object({ engine: z.literal('codex'), environment: id.optional(), session: z.uuid().optional() }).strict().refine(value => !value.session || !value.environment),
  z.object({ engine: z.literal('gemini'), project: text.max(128).optional(), session: id.optional(), newProject: z.literal(true).optional(),
    model: z.string().max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/() -]*$/).optional(), effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(), /** Remote agents take no Auto. */ level: z.enum(['plan', 'edits']).optional(),
    /** Its first message. It goes as `--prompt-interactive=…`, so it may start with a dash and have several lines. */ prompt: z.string().trim().min(1).max(20_000).refine(value => !value.includes('\0')).optional() }).strict()
    .refine(value => !value.newProject || (!value.project && !value.session)),
]).or(codexTask).or(z.object({ engine: z.literal('claude'), action: z.literal('attach'), session: z.string().regex(/^session_[a-zA-Z0-9_-]{1,120}$/) }).strict());

export type CloudTerminal = z.infer<typeof cloudTerminalSchema>;

export function cloudDestination(cloud: CloudTerminal): string {
  if (cloud.engine === 'claude') return cloud.action === 'attach' ? 'Session ' + cloud.session : 'New task\n' + cloud.task;
  if ('job' in cloud) {
    if (cloud.job === 'browse') return 'Browse Codex Cloud tasks';
    if (cloud.job === 'exec') return 'Environment ' + cloud.environment + '\nTask\n' + cloud.task;
    return (cloud.job === 'diff' ? 'Show changes for ' : 'Check status of ') + cloud.session;
  }
  if (cloud.engine === 'codex') return cloud.session ? 'Session ' + cloud.session : 'Environment ' + (cloud.environment || 'chosen by Codex');
  return [cloud.newProject ? 'New remote project named after the local folder' : 'Project ' + (cloud.project || 'chosen by Antigravity'), cloud.session ? 'Conversation ' + cloud.session : 'New conversation',
    ...(cloud.model ? ['Model ' + cloud.model] : []), ...(cloud.effort ? ['Effort ' + cloud.effort] : []), ...(cloud.level ? [cloud.level === 'plan' ? 'Plan only' : 'Allow edits'] : []), ...(cloud.prompt ? ['Task\n' + (cloud.prompt.length > 600 ? cloud.prompt.slice(0, 600) + '…' : cloud.prompt)] : [])].join('\n');
}
