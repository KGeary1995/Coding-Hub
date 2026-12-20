/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { configDefaults } from 'vitest/config';
import { readFileSync } from 'node:fs';

// The packaged app loads dist/index.html over file://, where response-header CSP from
// electron/main.ts never applies. Keep this in sync with the production policy there.
const PRODUCTION_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'self'; base-uri 'self'";

/**
 * The fonts' licences (SIL Open Font License 1.1) beside the fonts in a build: Vite copies the font files themselves,
 * which src/fonts/fonts.css names, but not the licence texts, which nothing imports. The phone's build uses it too.
 */
export function fontLicences(): Plugin {
  return {
    name: 'trace-font-licences',
    apply: 'build',
    generateBundle() { for (const name of ['OFL-InstrumentSans.txt', 'OFL-IBMPlexMono.txt']) this.emitFile({ type: 'asset', fileName: `assets/${name}`, source: readFileSync(new URL(`./src/fonts/${name}`, import.meta.url)) }); },
  };
}

function productionCsp(): Plugin {
  return {
    name: 'coding-hub-production-csp',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: PRODUCTION_CSP }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig({
  plugins: [react(), productionCsp(), fontLicences()],
  base: './',
  // CODING_HUB_NO_HMR=1: a page keeps the modules it loaded, so scripts/design-tour.cjs --dev is not reloaded by an edit.
  server: { host: '127.0.0.1', port: 5173, strictPort: true, hmr: process.env.CODING_HUB_NO_HMR === '1' ? false : undefined },
  // Built apps under release/ hold copies of the compiled tests, and agents' worktrees under .claude/ whole copies of the
  // repository (each run four times over made the heavy tests time out); only the sources are tested.
  // At most half the processors at once: each test file runs in a process of its own, and with one per processor (32 on the
  // owner's PC) a run took about 9 GB of Windows' commit limit; on a computer already busy with agents that ran out, and
  // tests failed at random as their workers, git or node children could not start (2026-12-05).
  // 20 s a test (Vitest's own limit is 5): GitHub's Windows runner is about five times slower than a desk computer, and tests
  // that take 1 s here (pty-manager's hierarchy routine) ran out of time there, which cost 1.75.0 five reruns.
  test: { setupFiles: ['./vitest.setup.ts'], exclude: [...configDefaults.exclude, 'release/**', '.claude/**'], maxWorkers: '50%', testTimeout: 20_000 },
  // noVNC (the linked-screen viewer) awaits at the top of a module; Electron's Chromium runs that, Vite's default target refuses it.
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
  build: {
    target: 'es2022',
    outDir: 'dist',
    rollupOptions: {
      output: { manualChunks: { terminal: ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-webgl'] } },
    },
  },
});
