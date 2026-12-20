// Renders build/icon.png (used for the .exe and installer icon) from the crocodile artwork.
//   npx electron scripts/make-icon.js
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const SIZE = 512;
  const croc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'assets', 'croc-head.svg'), 'utf8');
  const html = `<!DOCTYPE html><html><body style="margin:0;background:transparent;overflow:hidden">
    <div style="width:${SIZE}px;height:${SIZE}px;box-sizing:border-box;padding:16px">
      <div style="width:100%;height:100%;border-radius:112px;overflow:hidden;
        background:linear-gradient(150deg,#c4ffdd 0%,#7fffb6 45%,#3fd583 100%);
        box-shadow:inset 0 0 0 6px rgba(255,255,255,.55)">
        <img style="width:100%;height:100%;display:block" src="data:image/svg+xml;base64,${Buffer.from(croc).toString('base64')}">
      </div>
    </div></body></html>`;
  const win = new BrowserWindow({ width: SIZE, height: SIZE, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.setZoomFactor(1);
  await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
  await new Promise((r) => setTimeout(r, 800));
  let image = await win.webContents.capturePage();
  if (image.getSize().width !== SIZE) image = image.resize({ width: SIZE, height: SIZE, quality: 'best' });
  const out = path.join(__dirname, '..', 'build', 'icon.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, image.toPNG());
  console.log('wrote', out, JSON.stringify(image.getSize()));
  app.exit(0);
});
