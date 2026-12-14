import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { fontLicences } from './vite.config';
import { COMPRESSIBLE } from './electron/services/remote/phone-files';

/**
 * Brotli and gzip copies of the phone app's text files, written beside them once the build is done (audit A7): the
 * computer serves a phone the smaller copy its browser accepts (phone-files.ts), over a tailnet that may be slow, and
 * compressing at build time costs the computer nothing per request. Fonts and pictures are compressed already.
 */
function precompress(): Plugin {
  let outDir = '';
  return {
    name: 'trace-phone-precompress',
    apply: 'build',
    configResolved(config) { outDir = config.build.outDir.startsWith('/') || /^[A-Za-z]:/.test(config.build.outDir) ? config.build.outDir : join(config.root, config.build.outDir); },
    closeBundle() {
      const walk = (folder: string): string[] => readdirSync(folder).flatMap((name) => { const file = join(folder, name); return statSync(file).isDirectory() ? walk(file) : [file]; });
      for (const file of walk(outDir)) {
        if (!COMPRESSIBLE.test(file)) continue;
        const body = readFileSync(file); if (body.length < 1024) continue;
        writeFileSync(`${file}.br`, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }));
        writeFileSync(`${file}.gz`, gzipSync(body, { level: 9 }));
      }
    },
  };
}

// The phone app Trace serves to paired phones (electron/services/remote). It is built after the desktop renderer,
// into dist/phone, so it ships inside the app and needs nothing from the desktop bundle at runtime.
export default defineConfig({
  root: 'phone',
  // The chat view is React, shared with the desktop (src/components/chat).
  plugins: [react(), fontLicences(), precompress()],
  base: '/',
  // The version the app is built with: the phone compares it with its computer's and reloads itself after an update.
  define: { __TRACE_VERSION__: JSON.stringify(process.env.npm_package_version ?? (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version) },
  publicDir: 'public',
  // noVNC (the phone's Screen) awaits at the top of a module, which Vite's default target refuses.
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
  build: { outDir: '../dist/phone', emptyOutDir: true, assetsInlineLimit: 0, target: 'es2022' },
});
