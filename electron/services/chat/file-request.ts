import { z } from 'zod';

/** Only the CLI's own structured request. Never reconstruct an operation from its display name, text or shell command. */
export interface FileRequest { path: string; action: 'read' | 'edit'; change: string }
const file = z.string().min(1).max(1024);
const part = z.string().max(4000);
const read = z.object({ file_path: file, offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().optional() }).strict();
const edit = z.object({ file_path: file, old_string: part.min(1), new_string: part, replace_all: z.literal(false).optional() }).strict();

export function claudeFile(tool: unknown, input: unknown): FileRequest | undefined {
  if (tool === 'Read') {
    const request = read.safeParse(input);
    if (request.success) return { path: request.data.file_path, action: 'read', change: '' };
  }
  if (tool === 'Edit') {
    const request = edit.safeParse(input);
    if (request.success) return { path: request.data.file_path, action: 'edit', change: JSON.stringify([request.data.old_string, request.data.new_string]) };
  }
  return undefined;
}

/** A single in-place update from item/started. A later request must identify that exact live item and ask for no other grant. */
const update = z.tuple([z.object({ path: file, kind: z.object({ type: z.literal('update'), movePath: z.null().optional() }).strict(), diff: z.string().min(1).max(8000) }).strict()]);
export function codexFile(changes: unknown): FileRequest | undefined {
  const parsed = update.safeParse(changes);
  if (parsed.success) return { path: parsed.data[0].path, action: 'edit', change: parsed.data[0].diff };
  return undefined;
}
export const fileApproval = z.object({
  threadId: z.string().min(1), turnId: z.string().min(1), itemId: z.string().min(1),
  reason: z.string().nullish(), grantRoot: z.null().optional(),
}).strict();
