import fs from 'node:fs';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
};
/** The files the phone build writes brotli and gzip copies of (vite.phone.config.ts): text. Fonts and pictures are compressed already. */
export const COMPRESSIBLE = /\.(html|js|css|webmanifest|svg)$/;

/**
 * The compressed copies an Accept-Encoding header takes, best first: brotli, then gzip, each when the browser names it
 * without `q=0`. Empty for none (an older browser, or a request that names neither).
 */
export function acceptedEncodings(header: string | string[] | undefined): ('br' | 'gzip')[] {
  const accepted = new Set((Array.isArray(header) ? header.join(',') : header ?? '').split(',').flatMap((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(';').map((item) => item.trim());
    const q = params.find((param) => param.startsWith('q=')); return name && !(q && Number(q.slice(2)) === 0) ? [name] : [];
  }));
  return (['br', 'gzip'] as const).filter((encoding) => accepted.has(encoding));
}

/** A regular file, not a link, of at most 8 MB. */
function plain(file: string) { try { const stat = fs.lstatSync(file); return stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8 * 1024 * 1024; } catch { return false; } }
function readPlain(file: string): Buffer | null { try { return plain(file) ? fs.readFileSync(file) : null; } catch { return null; } }

/**
 * A file of the phone app build (`dist/phone`): `index.html` for `/`, and plainly named files at its top level or in
 * `assets/`. Nothing else under the app, and no links, can be reached; the compressed copies only as the file they
 * copy (`.br` and `.gz` are no type here). `acceptEncoding`: the request's header; the brotli or gzip copy the build
 * wrote is sent instead when the browser takes it (`encoding`, for Content-Encoding).
 */
export function phoneFile(root: string, pathname: string, acceptEncoding?: string | string[]): { body: Buffer; type: string; immutable: boolean; encoding: 'br' | 'gzip' | null } | null {
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^(assets\/)?[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(relative)) return null;
  const type = TYPES[path.extname(relative)]; if (!type) return null;
  const file = path.join(root, relative);
  if (!plain(file)) return null;
  // Built assets carry a content hash in their name, so phones may keep them; the page and manifest are always checked.
  const immutable = relative.startsWith('assets/');
  if (COMPRESSIBLE.test(relative)) for (const encoding of acceptedEncodings(acceptEncoding)) {
    const copy = readPlain(`${file}.${encoding === 'br' ? 'br' : 'gz'}`); if (copy) return { body: copy, type, immutable, encoding };
  }
  const body = readPlain(file); return body ? { body, type, immutable, encoding: null } : null;
}
