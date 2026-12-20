import { MAX_THUMBNAILS, THUMBNAIL_BYTES, THUMBNAIL_QUALITY, THUMBNAIL_SIDE, type ChatImage } from '../../../shared/chat';

/** What Electron's nativeImage offers: passed in (main.ts), so this runs and is tested without Electron. */
export interface Picture { isEmpty(): boolean; getSize(): { width: number; height: number }; resize(options: { width: number; height: number; quality?: 'good' | 'better' | 'best' }): Picture; toJPEG(quality: number): Buffer }
export type DecodePicture = (bytes: Buffer) => Picture;
/** Lower JPEG qualities tried before the picture is made smaller, and the smallest long side tried. */
const QUALITIES = [THUMBNAIL_QUALITY, 60, 40]; const SMALLEST = 80;

/**
 * A small JPEG of an image the person sent, as a data URL (shared/chat.ts THUMBNAIL_*): at most THUMBNAIL_SIDE px on its
 * long side, and at most THUMBNAIL_BYTES, at a lower quality or half the size again until it fits. Each try is made from
 * the image itself, so nothing is compressed twice. Null when the image cannot be read (corrupt, or a format the
 * platform's decoder lacks) or never fits.
 */
export function thumbnail(decode: DecodePicture, data: string): string | null {
  try {
    const picture = decode(Buffer.from(data, 'base64')); if (picture.isEmpty()) return null;
    const { width, height } = picture.getSize(); const long = Math.max(width, height); if (!(width > 0 && height > 0)) return null;
    for (let side = Math.min(THUMBNAIL_SIDE, long); ; side = Math.max(SMALLEST, Math.floor(side / 2))) {
      const scale = side / long;
      const sized = scale < 1 ? picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }) : picture;
      for (const quality of QUALITIES) { const jpeg = sized.toJPEG(quality); if (jpeg.length && jpeg.length <= THUMBNAIL_BYTES) return `data:image/jpeg;base64,${jpeg.toString('base64')}`; }
      if (side <= SMALLEST) return null;
    }
  } catch { return null; }
}

/** The next turn of the event loop. */
export const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
/**
 * The thumbnails of a message's images, at most MAX_THUMBNAILS; those that could not be made are left out (the thread
 * counts them). One image per turn of the event loop (`pause` before each): drawing one runs on the main process, about
 * 90 ms for a 4000×3000 photo (measured 2026-12-06), so ten would hold every window, channel and the phone for a second.
 */
export async function thumbnails(decode: DecodePicture, images: readonly Pick<ChatImage, 'data'>[], pause: () => Promise<void> = nextTurn): Promise<string[]> {
  const made: string[] = [];
  for (const image of images.slice(0, MAX_THUMBNAILS)) { await pause(); const url = thumbnail(decode, image.data); if (url) made.push(url); }
  return made;
}
