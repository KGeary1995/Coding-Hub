import fs from 'node:fs';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

/**
 * Codex rollouts as Codex now keeps them: the newest as `.jsonl`, older ones compressed to `.jsonl.zst` (zstd, one file
 * per rollout; codex-cli 0.174 had compressed 174 of 179 on one computer, 2026-12-06). Both are the same lines, so readers
 * decompress in memory (Node's zlib has zstd from 22.15; Electron 44 ships Node 24) and read them as they read a `.jsonl`.
 */
export const COMPRESSED = '.zst';
/** A conversation file name: Claude Code's transcripts and Codex's rollouts, compressed or not. */
export const isLog = (name: string) => name.endsWith('.jsonl') || name.endsWith(`.jsonl${COMPRESSED}`);
export const isCompressed = (file: string) => file.endsWith(COMPRESSED);
/** The rollout's name as a `.jsonl`: the same rollout before and after Codex compressed it. */
export const plainName = (file: string) => isCompressed(file) ? file.slice(0, -COMPRESSED.length) : file;
/** No rollout read in memory is larger than this (the largest seen, 2026-12-06, was 72 MB); a larger one is not read. */
export const ROLLOUT_LIMIT = 256 * 1024 * 1024;
const decompress = promisify(zlib.zstdDecompress) as (buffer: Buffer, options: zlib.ZstdOptions) => Promise<Buffer>;

/** A whole rollout's bytes, decompressed when it is compressed; throws when it is larger than `limit` once decompressed. */
export async function readRollout(file: string, limit = ROLLOUT_LIMIT): Promise<Buffer> {
  const bytes = await fs.promises.readFile(file); if (!isCompressed(file)) { if (bytes.length > limit) throw new RangeError('Too large.'); return bytes; }
  return decompress(bytes, { maxOutputLength: limit });
}
/** `readRollout` without waiting: for a resumed run's last usage, read once as it starts. */
export function readRolloutSync(file: string, limit = ROLLOUT_LIMIT): Buffer {
  const bytes = fs.readFileSync(file); if (!isCompressed(file)) { if (bytes.length > limit) throw new RangeError('Too large.'); return bytes; }
  return zlib.zstdDecompressSync(bytes, { maxOutputLength: limit });
}
/** The first `bytes` of a rollout (fewer when it is shorter): a compressed one is decompressed only that far. */
export async function rolloutHead(file: string, bytes: number): Promise<Buffer> {
  if (!isCompressed(file)) {
    const handle = await fs.promises.open(file, 'r');
    try { const buffer = Buffer.alloc(Math.min((await handle.stat()).size, bytes)); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); return buffer.subarray(0, bytesRead); } finally { await handle.close(); }
  }
  return new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = []; let length = 0; const input = fs.createReadStream(file); const output = zlib.createZstdDecompress();
    const done = () => { input.destroy(); output.destroy(); resolve(Buffer.concat(parts).subarray(0, bytes)); };
    output.on('data', (part: Buffer) => { parts.push(part); length += part.length; if (length >= bytes) done(); });
    output.on('end', done); output.on('error', reject); input.on('error', reject); input.pipe(output);
  });
}
