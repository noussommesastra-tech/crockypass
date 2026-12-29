// Renders the manuals to PDF with Chromium's print engine.
//   (from the project folder)  npx electron docs/tools/render-pdf.js [user-manual.html|brand-manual.html]
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const docs = path.join(__dirname, '..');
const jobs = [
  ['user-manual.html', 'CrockyPass-User-Manual-v1.1.0.pdf'],
  ['brand-manual.html', 'CrockyPass-Brand-Manual-v1.1.0.pdf'],
].filter(([html]) => fs.existsSync(path.join(docs, html)))
  .filter(([html]) => !process.argv.some((a) => a.endsWith('.html')) || process.argv.includes(html));

// One manual per Electron process: rendering both in one process makes the second load fail.
const picked = process.argv.filter((a) => a.endsWith('.html'));
if (!picked.length) {
  const { spawnSync } = require('child_process');
  for (const [html] of jobs) spawnSync(process.execPath, [__filename, html], { stdio: 'inherit' });
  process.exit(0);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  for (const [html, pdf] of jobs) {
    const win = new BrowserWindow({ width: 1100, height: 1400, show: false });
    win.webContents.on('render-process-gone', (e, d) => console.log('renderer gone', html, d.reason));
    await win.loadFile(path.join(docs, html)).catch((e) => console.log('load warning', html, e.message));
    await win.webContents.executeJavaScript(
      `Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))])`
    );
    await new Promise((r) => setTimeout(r, 600));
    const data = await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateDocumentOutline: true, generateTaggedPDF: true });
    fs.writeFileSync(path.join(docs, pdf), data);
    console.log('wrote', pdf, Math.round(data.length / 1024) + ' KB');
    win.destroy();
  }
  app.exit(0);
});
