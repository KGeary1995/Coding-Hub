import type { ChatImage } from '../../shared/chat';
import { FILE_LIMIT, MAX_FILES, nameable } from '../../shared/attached-files';

const SUPPORTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** Claude accepts images up to about 5 MB; larger ones (and other formats) are redrawn as JPEG, at most 2000 px. */
const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024;

export function readImage(file: Blob): Promise<ChatImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.onload = () => {
      const url = String(reader.result); const data = url.slice(url.indexOf(',') + 1);
      if (SUPPORTED.includes(file.type) && data.length * 0.75 <= MAX_IMAGE_BYTES) { resolve({ mediaType: file.type as ChatImage['mediaType'], data }); return; }
      const image = new Image();
      image.onerror = () => reject(new Error('That file is not an image Trace can send.'));
      image.onload = () => {
        const scale = Math.min(1, 2000 / Math.max(image.width, image.height)); const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        const jpeg = canvas.toDataURL('image/jpeg', 0.85); resolve({ mediaType: 'image/jpeg', data: jpeg.slice(jpeg.indexOf(',') + 1) });
      };
      image.src = url;
    };
    reader.readAsDataURL(file);
  });
}

/** What Trace said before it took files (its /api/chat refused the request): a computer still on 1.101.0 or older. */
const OLD = 'Invalid chat request';
const named = (file: Blob) => (file as Partial<File>).name || 'pasted file';

/**
 * Files the person chose, dropped or pasted, of any kind: pictures go to the agent as pictures (one Trace cannot draw goes
 * as a file), anything else by its path, which `locate` says. What could not be taken is said, and the rest still attached.
 */
export async function takeFiles(chosen: readonly Blob[], locate: (file: Blob) => Promise<string>): Promise<{ images: ChatImage[]; files: string[]; problem: string }> {
  const images: ChatImage[] = []; const files: string[] = []; let problem = chosen.length > MAX_FILES ? `A message takes up to ${MAX_FILES} files.` : '';
  // One after another: the computer takes only so many requests from one device at once.
  for (const file of chosen.slice(0, MAX_FILES)) {
    if (file.type.startsWith('image/')) { const image = await readImage(file).catch(() => null); if (image) { images.push(image); continue; } }
    try { files.push(await locate(file)); } catch (error) { problem = (error as Error).message; }
  }
  return { images, files, problem };
}
/** Sends a file to the computer that runs the chat (chat request `attach`), and answers with its path there. */
export async function sendFile(file: Blob, attach: (name: string, data: string) => Promise<{ path?: string } | null | undefined | void>): Promise<string> {
  const name = named(file); if (file.size > FILE_LIMIT) throw new Error(`${name} is larger than ${FILE_LIMIT / 1024 / 1024} MB. Copy it to that computer and attach it there.`);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onerror = () => reject(new Error(`${name} could not be read. A folder cannot be sent: zip it first.`));
    reader.onload = () => { const url = String(reader.result); resolve(url.includes(',') ? url.slice(url.indexOf(',') + 1) : ''); }; reader.readAsDataURL(file);
  });
  const kept = await attach(name, data).catch((error: Error) => { throw error.message.startsWith(OLD) ? new Error('Update Trace on that computer to send it files.') : error; });
  if (!kept?.path) throw new Error('Update Trace on that computer to send it files.'); return kept.path;
}
/** Where a file on this computer is, or null for one that is nowhere (copied from a page, say) or whose name @"path" cannot carry. */
export const pathHere = (file: Blob): string | null => { let path = ''; try { path = window.codingHub?.pathForFile(file as File) ?? ''; } catch { /* Not a file from the disk. */ } return nameable(path) ? path : null; };
