// Builds build/crocky.ico (the Windows icon of .crocky files) from build/crocky-file.webp.
//   npx electron scripts/make-file-icon.js
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16];
const buildDir = path.join(__dirname, '..', 'build');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const source = fs.readFileSync(path.join(buildDir, 'crocky-file.webp')).toString('base64');
  const win = new BrowserWindow({ width: 300, height: 300, show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');

  // Crop to the drawing (ignoring the empty transparent margin), then render every size.
  const result = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/webp;base64,${source}';
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const full = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const fctx = full.getContext('2d');
    fctx.drawImage(img, 0, 0);
    const px = fctx.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    const cornerAlpha = px[3];
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, side = Math.max(bw, bh);
    const pngs = {};
    for (const size of ${JSON.stringify(SIZES)}) {
      const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const pad = size >= 48 ? size * 0.03 : 0;
      const scale = (size - pad * 2) / side;
      // step down through an intermediate canvas so small sizes stay crisp
      let src = full, sx = x0, sy = y0, sw = bw, sh = bh;
      while (sw * 0.5 > bw * scale) {
        const half = Object.assign(document.createElement('canvas'), { width: Math.ceil(sw / 2), height: Math.ceil(sh / 2) });
        const hctx = half.getContext('2d');
        hctx.imageSmoothingQuality = 'high';
        hctx.drawImage(src, sx, sy, sw, sh, 0, 0, half.width, half.height);
        src = half; sx = 0; sy = 0; sw = half.width; sh = half.height;
      }
      const dw = bw * scale, dh = bh * scale;
      ctx.drawImage(src, sx, sy, sw, sh, (size - dw) / 2, (size - dh) / 2, dw, dh);
      pngs[size] = c.toDataURL('image/png').split(',')[1];
    }
    return { w, h, box: [x0, y0, x1, y1], cornerAlpha, pngs };
  })()`, true);

  console.log('source', result.w + 'x' + result.h, 'drawing box', result.box.join(','), 'corner alpha', result.cornerAlpha);
  if (result.cornerAlpha !== 0) console.log('WARNING: the image background is not transparent');

  // ICO container holding one PNG per size.
  const images = SIZES.map((size) => ({ size, data: Buffer.from(result.pngs[size], 'base64') }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = header.length + dir.length;
  images.forEach((im, i) => {
    const e = i * 16;
    dir[e] = im.size === 256 ? 0 : im.size;
    dir[e + 1] = im.size === 256 ? 0 : im.size;
    dir[e + 2] = 0;
    dir[e + 3] = 0;
    dir.writeUInt16LE(1, e + 4);
    dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(im.data.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += im.data.length;
  });
  fs.writeFileSync(path.join(buildDir, 'crocky.ico'), Buffer.concat([header, dir, ...images.map((im) => im.data)]));
  if (process.env.CROCKY_ICON_PREVIEW) {
    for (const size of [256, 48, 32, 16]) fs.writeFileSync(path.join(process.env.CROCKY_ICON_PREVIEW, 'file-icon-' + size + '.png'), images.find((im) => im.size === size).data);
  }
  console.log('wrote build/crocky.ico with sizes', SIZES.join(', '));
  app.exit(0);
});
