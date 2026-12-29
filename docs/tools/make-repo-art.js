// Renders the repository artwork (README banner, social preview, release announcement) to PNG.
//   (from the project folder)  npx electron docs/tools/make-repo-art.js
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, '..', 'assets', 'repo');
// [art id, file name, width, height, scale]
const jobs = [
  ['banner', 'banner.png', 1280, 420, 2],
  ['social', 'social-preview.png', 1280, 640, 1],
  ['release', 'release-1.1.0.png', 1280, 640, 2],
];

// One image per Electron process: loading a second page in the same process fails.
const picked = jobs.filter(([id]) => process.argv.includes(id));
if (!picked.length) {
  const { spawnSync } = require('child_process');
  for (const [id] of jobs) spawnSync(process.execPath, [__filename, id], { stdio: 'inherit' });
  process.exit(0);
}

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  for (const [id, file, width, height, scale] of picked) {
    const win = new BrowserWindow({
      width, height, show: false, frame: false, transparent: true, useContentSize: true,
      webPreferences: { offscreen: true, zoomFactor: scale },
    });
    win.setContentSize(width * scale, height * scale);
    await win.loadFile(path.join(__dirname, 'repo-art.html'), { query: { art: id } });
    win.webContents.setZoomFactor(scale);
    await win.webContents.executeJavaScript(
      `Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))])`
    );
    await new Promise((r) => setTimeout(r, 700));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: width * scale, height: height * scale });
    fs.writeFileSync(path.join(out, file), image.toPNG());
    console.log('wrote', file, image.getSize());
    win.destroy();
  }
  app.exit(0);
});
