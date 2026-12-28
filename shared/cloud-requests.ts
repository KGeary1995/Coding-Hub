import { z } from 'zod';
import { CLAUDE_ID, type CloudRequest } from './cloud-sessions';

/** The check of a CloudRequest, apart from its type: the phone loads that file and never zod (seat-model.test.ts). */
// `-` first would be read as an option by a CLI; every one of these also goes by standard input or after `=`.
const text = z.string().trim().min(1).max(20_000).refine((value) => !value.includes('\0'));
const id = z.uuid(); export const cloudModel = z.string().max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]*$/); export const cloudEffort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
const environment = z.string().trim().min(1).max(128).regex(/^[^-\x00-\x1f\x7f][^\x00-\x1f\x7f]*$/);
const place = { directory: z.string().min(1).max(4096).refine((value) => !value.includes('\0')), profileId: z.uuid().optional() };
export const cloudRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cloud-list') }).strict(),
  z.object({ action: z.literal('cloud-start'), engine: z.literal('claude'), task: text, model: cloudModel.optional(), effort: cloudEffort.optional(), level: z.enum(['plan', 'edits', 'auto']), ...place }).strict(),
  z.object({ action: z.literal('cloud-start-codex'), task: text, environment, ...place }).strict(),
  z.object({ action: z.literal('cloud-add'), link: z.string().trim().min(1).max(500), ...place, profiles: z.object({ claude: z.uuid().optional(), codex: z.uuid().optional() }).strict().optional() }).strict(),
  z.object({ action: z.literal('cloud-check'), id }).strict(),
  z.object({ action: z.literal('cloud-earlier'), id }).strict(),
  z.object({ action: z.literal('cloud-send'), id, text }).strict(),
  z.object({ action: z.literal('cloud-model'), id, model: cloudModel.optional(), effort: cloudEffort.optional() }).strict().refine((value) => value.model || value.effort),
  z.object({ action: z.literal('cloud-apply'), id }).strict(),
  z.object({ action: z.literal('cloud-seen'), id }).strict(),
  z.object({ action: z.literal('cloud-rename'), id, title: z.string().trim().min(1).max(100) }).strict(),
  z.object({ action: z.literal('cloud-open'), id }).strict(),
  z.object({ action: z.literal('cloud-remove'), id }).strict(),
]) satisfies z.ZodType<CloudRequest>;
/** A Claude Code session's ID, for a chat here that goes on from it (`--teleport`). */
export const cloudSessionId = z.string().regex(CLAUDE_ID);
