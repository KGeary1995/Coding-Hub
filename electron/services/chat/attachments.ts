import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** How long a file sent to this computer for a chat is kept. */
export const ATTACHMENT_DAYS = 14;
/** A name that is a file's own on Windows and macOS alike: never a path, a hidden file or a Windows device. */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = (name.split(/[\\/]/).at(-1) ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
  const ending = path.extname(plain).slice(0, 20); const short = plain.length > 120 ? plain.slice(0, 120 - ending.length) + ending : plain;
  return !short ? 'file' : /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(short) ? `_${short}` : short;
}
/** Keeps a file a phone, a linked computer or a paste sent for a chat, in a folder of its own that only this person reads, and says where. */
export async function saveAttachment(root: string, name: string, data: string): Promise<string> {
  const folder = path.join(root, randomUUID()); await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, safeName(name)); await writeFile(file, Buffer.from(data, 'base64'), { mode: 0o600, flag: 'wx' }); return file;
}
/** Removes the ones older than ATTACHMENT_DAYS: only folders named as saveAttachment names them. */
export async function clearAttachments(root: string, now = Date.now()) {
  for (const name of await readdir(root).catch(() => [])) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(name)) continue;
    const folder = path.join(root, name); const found = await stat(folder).catch(() => null);
    if (found?.isDirectory() && now - found.mtimeMs > ATTACHMENT_DAYS * 86_400_000) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
