// Screenshots of the Settings proposals (the three, and A+B, the owner's choice) at the screen sizes they are judged at, with the repository's Electron
// driven by playwright-core (as scripts/scale-tour.cjs does). Each size is emulated in one hidden window (Chromium's
// device metrics), so a 2560 x 1440 shot does not depend on this computer's own screen, and a display scale draws the
// text at that scale as Windows does: 1366 x 768 at 150% is a page of 911 x 512 CSS pixels in a 1366 x 768 picture.
// Usage: node docs/design/proposals-settings-2026-12/capture.cjs [--only=AB,A-,B-1366]
// Out: shots/<option>-<width>x<height>[-<scale>][-<state>].png beside this file.
if (process.versions.electron) {
  /** Electron's side: one hidden window that the Node side drives. */
  const { app, BrowserWindow } = require('electron');
  app.whenReady().then(() => { new BrowserWindow({ show: false, width: 1280, height: 720, useContentSize: true }).loadURL('about:blank'); });
  return;
}
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { _electron } = require('playwright-core');

const HERE = __dirname; const OUT = path.join(HERE, 'shots');
const FILES = { AB: 'ab-combined.html', A: 'a-one-list.html', B: 'b-agents.html', C: 'c-one-page.html' };
/** [screen width, height, display scale]: the page is the screen divided by the scale. */
const SIZES = [[1280, 720, 1], [1366, 768, 1], [1366, 768, 1.5], [1920, 1080, 1], [2560, 1440, 1]];
/** Each option's first section at every size, then a few states worth seeing: [option, screen, scale, name, query]. */
const STATES = [
  ['AB', 1366, 1, 'claude', 'section=agent:claude'], ['AB', 1366, 1.5, 'claude', 'section=agent:claude'], ['AB', 1920, 1, 'claude', 'section=agent:claude'], ['AB', 2560, 1, 'claude', 'section=agent:claude'],
  ['AB', 1366, 1, 'devices', 'section=devices'], ['AB', 1366, 1.5, 'appearance', 'section=appearance'], ['AB', 1920, 1, 'devices', 'section=devices&focus=phone'], ['AB', 2560, 1, 'devices', 'section=devices'], ['AB', 1366, 1.5, 'menu', 'menu=1'], ['AB', 1366, 1, 'search-codex', 'q=codex'],
  ['A', 1366, 1, 'search-phone', 'section=agents&q=phone'], ['A', 1366, 1.5, 'menu', 'menu=1'], ['A', 1920, 1, 'devices', 'section=devices&focus=phone&toggle=share-screen'],
  ['B', 1366, 1, 'claude', 'page=agent:claude&toggle=suggest'], ['B', 1920, 1, 'claude', 'page=agent:claude'], ['B', 1366, 1.5, 'claude', 'page=agent:claude'], ['B', 2560, 1, 'devices', 'page=devices'], ['B', 1366, 1, 'search-budget', 'q=budget'],
  ['C', 1366, 1, 'search-update', 'q=update'], ['C', 1920, 1, 'devices', 'at=devices'], ['C', 1366, 1.5, 'toc', 'toc=1'],
];
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') ?? [];
const wanted = (name) => !only.length || only.some((o) => name.startsWith(o));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const electron = require('electron'); // the path to the binary, from Node
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: electron, args: [__filename], env });
  const page = await app.firstWindow(); const cdp = await page.context().newCDPSession(page);
  const shots = [
    ...Object.keys(FILES).flatMap((o) => SIZES.map(([w, h, s]) => [o, w, h, s, '', ''])),
    ...STATES.map(([o, w, s, name, q]) => [o, w, SIZES.find((x) => x[0] === w)[1], s, name, q]),
  ];
  for (const [option, w, h, scale, name, query] of shots) {
    const file = `${option}-${w}x${h}${scale !== 1 ? `-${scale * 100}` : ''}${name ? `-${name}` : ''}.png`; if (!wanted(file)) continue;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: Math.round(w / scale), height: Math.round(h / scale), deviceScaleFactor: scale, mobile: false });
    await page.goto(`${pathToFileURL(path.join(HERE, FILES[option])).href}?shot=1${query ? `&${query}` : ''}`);
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 300))));
    // Electron's own capture: Playwright's screenshot waits for a frame a hidden window never sends.
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(OUT, file), Buffer.from(png, 'base64'));
    console.log(file, `${Math.round(w / scale)}x${Math.round(h / scale)} CSS px`, `${Math.round(fs.statSync(path.join(OUT, file)).size / 1024)} KB`);
  }
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
