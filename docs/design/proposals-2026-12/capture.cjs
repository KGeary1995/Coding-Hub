/* Screenshots of the three proposals at 1920 x 1080, and of each Projects card, with the repository's Electron:
     node_modules\electron\dist\electron.exe docs\design\proposals-2026-12\capture.cjs
   Needs the network for Google Fonts (index.html waits for them before each capture). */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
/** Each shot closes its window before the next opens; without this the app would quit after the first. */
app.on('window-all-closed', () => {});
const SHOTS = [
  ['A-screen', 'A-mixing-desk.png'], ['B-screen', 'B-transit.png'], ['C-screen', 'C-midnight-refined.png'],
  ['A-card', 'A-projects-card.png'], ['B-card', 'B-projects-card.png'], ['C-card', 'C-projects-card.png'],
];

app.whenReady().then(async () => {
  const out = path.join(__dirname, 'screens'); fs.mkdirSync(out, { recursive: true });
  for (const [id, file] of SHOTS) {
    const win = new BrowserWindow({ show: false, width: 1920, height: 1080, useContentSize: true, webPreferences: { offscreen: true } });
    await win.loadFile(path.join(__dirname, 'index.html'), { query: { shot: id } });
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 600)))');
    const r = await win.webContents.executeJavaScript(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), width: Math.ceil(b.width), height: Math.ceil(b.height) }; })()`);
    const image = await win.webContents.capturePage(r);
    fs.writeFileSync(path.join(out, file), image.toPNG());
    console.log(file, image.getSize());
    win.destroy();
  }
  app.quit();
});
