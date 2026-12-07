import { describe, expect, it } from 'vitest';
import { isThumbnail, MAX_THUMBNAILS, THUMBNAIL_BYTES, THUMBNAIL_QUALITY, THUMBNAIL_SIDE } from '../../../shared/chat';
import { thumbnail, thumbnails, type DecodePicture, type Picture } from './thumbnails';

/**
 * A stand-in for Electron's nativeImage: a picture of a size whose JPEG takes `bytesPerPixel` a pixel at quality 100
 * (less at lower qualities), recording every resize and encoding asked of it.
 */
function pictures(bytesPerPixel = 0.1) {
  const asked: { resized: { width: number; height: number }[]; encoded: { width: number; quality: number }[] } = { resized: [], encoded: [] };
  const make = (width: number, height: number): Picture => ({
    isEmpty: () => width === 0, getSize: () => ({ width, height }),
    resize: ({ width: w, height: h }) => { asked.resized.push({ width: w, height: h }); return make(w, h); },
    // Never more than twice the limit: only "over or under" matters, and a picture that never fits once asked for 160 GB
    // here, which macOS tried to give it (Windows refused at once), so the test process was killed.
    toJPEG: (quality) => { asked.encoded.push({ width, quality }); return Buffer.alloc(Math.min(Math.ceil(width * height * bytesPerPixel * quality / 100), THUMBNAIL_BYTES * 2), 7); },
  });
  /** Decodes "WIDTHxHEIGHT" (as base64 of that text); anything else is not a picture. */
  const decode: DecodePicture = (bytes) => { const match = /^(\d+)x(\d+)$/.exec(bytes.toString('utf8')); return match ? make(Number(match[1]), Number(match[2])) : make(0, 0); };
  return { asked, decode };
}
const image = (width: number, height: number) => Buffer.from(`${width}x${height}`).toString('base64');
const size = (url: string) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').length;

describe('thumbnails of the person’s images', () => {
  it('draws a large screenshot at most THUMBNAIL_SIDE px on its long side, as a JPEG data URL the threads accept', () => {
    const { asked, decode } = pictures(0.05);
    const url = thumbnail(decode, image(1170, 2532))!;
    expect(url.startsWith('data:image/jpeg;base64,')).toBe(true); expect(isThumbnail(url)).toBe(true);
    expect(asked.resized).toEqual([{ width: Math.round(1170 * THUMBNAIL_SIDE / 2532), height: THUMBNAIL_SIDE }]);
    expect(asked.encoded).toEqual([{ width: 296, quality: THUMBNAIL_QUALITY }]); expect(size(url)).toBeLessThanOrEqual(THUMBNAIL_BYTES);
  });
  it('keeps a small picture its size', () => {
    const { asked, decode } = pictures();
    expect(thumbnail(decode, image(300, 200))).not.toBeNull(); expect(asked.resized).toEqual([]);
  });
  it('never goes over THUMBNAIL_BYTES: a lower quality first, then smaller, each from the image itself', () => {
    // At 640 × 640 even quality 40 is 2 bytes a pixel × 0.4 = 327 KB; at 320 × 320, quality 80 is 164 KB, quality 60 is 123 KB.
    const { asked, decode } = pictures(2);
    const url = thumbnail(decode, image(2000, 2000))!;
    expect(size(url)).toBeLessThanOrEqual(THUMBNAIL_BYTES);
    expect(asked.resized).toEqual([{ width: 640, height: 640 }, { width: 320, height: 320 }]);
    expect(asked.encoded).toEqual([{ width: 640, quality: 80 }, { width: 640, quality: 60 }, { width: 640, quality: 40 }, { width: 320, quality: 80 }, { width: 320, quality: 60 }]);
  });
  it('gives up on a picture that never fits rather than sending a large one', () => {
    const { decode } = pictures(1_000_000);
    expect(thumbnail(decode, image(2000, 1000))).toBeNull();
  });
  it('makes none of a corrupt image, or one the decoder throws on, and leaves those out of a message’s thumbnails', async () => {
    const { decode } = pictures();
    expect(thumbnail(decode, Buffer.from('not an image').toString('base64'))).toBeNull();
    expect(thumbnail(() => { throw new Error('bad PNG'); }, image(10, 10))).toBeNull();
    expect(thumbnail(decode, image(0, 5))).toBeNull();
    expect(await thumbnails(decode, [{ data: image(100, 100) }, { data: 'garbage' }, { data: image(50, 80) }])).toHaveLength(2);
  });
  it('draws at most MAX_THUMBNAILS a message', async () => {
    const { decode } = pictures();
    expect(await thumbnails(decode, Array.from({ length: MAX_THUMBNAILS + 3 }, () => ({ data: image(20, 20) })))).toHaveLength(MAX_THUMBNAILS);
  });
  it('lets the main process do other work between images (a 4000×3000 photo takes about 90 ms to draw)', async () => {
    const { asked, decode } = pictures(); const seen: number[] = [];
    const made = await thumbnails(decode, [{ data: image(4000, 3000) }, { data: image(4000, 3000) }, { data: image(4000, 3000) }], async () => { seen.push(asked.resized.length); });
    expect(made).toHaveLength(3); expect(seen).toEqual([0, 1, 2]);
  });
});
