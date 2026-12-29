// Takes every screenshot of the User's Manual from the real app, with example data,
// and records where the annotated elements are (assets/screens/boxes.js).
//   (from the project folder)  npx electron docs/tools/capture-screens.js
// The app runs against a throwaway data folder, so no real vault is read or changed.
'use strict';
const { app, BrowserWindow, dialog, clipboard, powerMonitor } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const out = process.env.CROCKY_SHOTS_OUT || path.join(__dirname, '..', 'assets', 'screens');
fs.mkdirSync(out, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'crocky-shots-'));
app.setPath('userData', path.join(work, 'userData'));

// The window is often behind other windows while this runs: keep it drawing and its timers at full speed.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

require('../../src/main/main.js');
const { createShareFile } = require('../../src/main/vault');

const VIEW = { w: 1119, h: 760 }; // the manual's screenshots are this size, at 2x
const MASTER = 'Swamp-Guard-Lantern-2026!';
const PIN = '4827';

let nextSavePath = null;
let nextOpenPath = null;
dialog.showSaveDialog = async () => (nextSavePath ? { canceled: false, filePath: nextSavePath } : { canceled: true });
dialog.showOpenDialog = async () => (nextOpenPath ? { canceled: false, filePaths: [nextOpenPath] } : { canceled: true, filePaths: [] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const boxes = {};
const taken = [];

app.whenReady().then(async () => {
  let win;
  for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(50);
  const wc = win.webContents;
  if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
  wc.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log('renderer:', e.message);
  });
  wc.setBackgroundThrottling(false);
  win.setIgnoreMouseEvents(true); // the real mouse must not mix with the simulated drags
  const giveUp = setTimeout(() => {
    console.log('CAPTURE STALLED after ' + taken.length + ' screenshots (last: ' + taken[taken.length - 1] + ')');
    app.exit(1);
  }, 6 * 60 * 1000);
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: VIEW.w, height: VIEW.h, deviceScaleFactor: 2, mobile: false });
  await sleep(900);

  const run = (target, code) => target.executeJavaScript(`(async () => { ${code} })()`, true);
  const js = (code) => run(wc, code);
  const node = (spec) => (/^[#.\[]/.test(spec) ? `document.querySelector(${JSON.stringify(spec)})` : spec);

  /** Save a screenshot and the boxes of the elements the manual points at. */
  const shot = async (name, marks = {}, wait = 900) => {
    await sleep(wait);
    const found = await js(`
      const out = { _vw: innerWidth, _vh: innerHeight };
      const marks = { ${Object.entries(marks).map(([k, v]) => JSON.stringify(k) + ': () => ' + node(v)).join(', ')} };
      for (const key in marks) {
        const e = marks[key]();
        if (!e) { out[key] = null; continue; }
        const r = e.getBoundingClientRect();
        out[key] = { x: r.x, y: r.y, w: r.width, h: r.height };
      }
      return out;
    `);
    for (const key in found) if (found[key] === null) console.log('MISSING box', name, key);
    boxes[name] = found;
    const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'webp', quality: 90 });
    fs.writeFileSync(path.join(out, name + '.webp'), Buffer.from(data, 'base64'));
    taken.push(name);
    console.log('shot', name);
  };

  const set = (id, value) => js(`const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true }));`);
  const click = (sel) => js(`${node(sel)}.click();`);
  const visible = (id) => js(`return !document.getElementById(${JSON.stringify(id)}).hidden;`);
  const waitFor = async (id, want = true) => {
    for (let i = 0; i < 200; i++) {
      if ((await visible(id)) === want) return true;
      await sleep(50);
    }
    throw new Error('timed out waiting for #' + id + ' ' + (want ? 'to show' : 'to hide'));
  };
  const until = async (code, what) => {
    for (let i = 0; i < 200; i++) {
      if (await js(code)) return;
      await sleep(50);
    }
    throw new Error('timed out: ' + what);
  };
  const submit = (id) => js(`document.getElementById(${JSON.stringify(id)}).requestSubmit();`);
  const cardSel = async (name) =>
    '.card[data-keeper="' + (await js(`return Array.from(document.querySelectorAll('.card[data-keeper]')).find((c) => c.querySelector('.card-name').textContent === ${JSON.stringify(name)}).dataset.keeper;`)) + '"]';
  const eggSel = async (name) =>
    '.egg[data-egger="' + (await js(`return Array.from(document.querySelectorAll('.egg')).find((c) => c.querySelector('.egg-name').textContent === ${JSON.stringify(name)}).dataset.egger;`)) + '"]';
  const eggs = () => js(`return document.querySelectorAll('.egg').length;`);
  const rect = (sel, target = wc) =>
    target.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, true);
  const mouse = (target, type, x, y) => target.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
  // Drags are pointer events dispatched in the page: the real mouse and the window focus cannot disturb them.
  const pointer = (type, x, y) =>
    js(`
      const target = ${JSON.stringify(type)} === 'pointerdown' ? document.elementFromPoint(${x}, ${y}) : window;
      target.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, button: 0, buttons: 1, pointerId: 1, isPrimary: true }));
    `);
  /** Press on one element (near its top left corner) and carry it over another, leaving the button down. */
  const carry = async (from, to, shiftX = 0, shiftY = 0) => {
    const a = await rect(from);
    const b = await rect(to);
    a.x -= 100;
    a.y -= 82;
    await pointer('pointerdown', a.x, a.y);
    for (let i = 1; i <= 10; i++) await pointer('pointermove', a.x + ((b.x + shiftX - a.x) * i) / 10, a.y + ((b.y + shiftY - a.y) * i) / 10);
    return { x: b.x + shiftX, y: b.y + shiftY };
  };
  // Keys are dispatched in the page, so they arrive even when the window does not have the focus.
  const key = (name, modifiers = []) =>
    js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name === 'Z' ? 'z' : name)}, ctrlKey: ${modifiers.includes('control')}, bubbles: true, cancelable: true }));`);
  const rightClick = (sel) =>
    js(`const e = document.querySelector(${JSON.stringify(sel)}); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 40 }));`);
  const tile = (bg, fg, letter) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" rx="56" fill="${bg}"/><text x="128" y="172" font-family="Segoe UI" font-size="140" font-weight="700" text-anchor="middle" fill="${fg}">${letter}</text></svg>`;
  const giveFile = (inputId, svg) =>
    js(`
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(svg)}], 'logo.svg', { type: 'image/svg+xml' }));
      const input = document.getElementById(${JSON.stringify(inputId)});
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    `);
  const fillKeeper = async (k) => {
    await set('k-name', k.name);
    await set('k-username', k.username);
    await set('k-password', k.password);
    await set('k-notes', k.notes || '');
    if (k.logo) {
      await giveFile('logo-file', k.logo);
      await until(`return !document.getElementById('logo-img').hidden;`, 'logo of ' + k.name);
    }
  };
  const addKeeper = async (k) => {
    await click('#fab');
    await click('#fab-keeper');
    await waitFor('panel');
    await fillKeeper(k);
    await submit('keeper-form');
    await waitFor('panel', false);
  };
  const header = { share: '#btn-share', load: '#btn-load', lock: '#btn-lock' };

  try {
    // ================================================================ sign in and create the vault
    await shot('01-signin', { art: '.auth-art', tabs: '.segmented', username: '#auth-username', password: `document.getElementById('auth-password').closest('.input-wrap')`, eye: '[data-toggle="auth-password"]', submit: '#auth-submit', foot: '#auth-foot' });

    await click('#tab-register');
    await set('auth-username', 'Croc Star');
    await set('auth-password', 'swamp');
    await shot('02a-register-weak', { strength: '#strength' });
    await set('auth-password', MASTER);
    await set('auth-confirm', MASTER);
    const registerMarks = {
      tabs: '#tab-register',
      username: '#auth-username',
      password: `document.getElementById('auth-password').closest('.input-wrap')`,
      confirm: `document.getElementById('auth-confirm').closest('.input-wrap')`,
      strength: '#strength',
      file: '#file-pick',
      submit: '#auth-submit',
    };
    await shot('02-register', registerMarks);
    await set('auth-confirm', 'Swamp-Guard-Lantern-2025!');
    await click('#auth-submit');
    await until(`return !document.getElementById('auth-error').hidden;`, 'mismatch error');
    await shot('03-register-mismatch', { error: '#auth-error' });
    await set('auth-confirm', MASTER);
    await click('#auth-submit');
    await waitFor('view-app');
    await shot('04-empty', { add: '[data-add]', brand: '#btn-settings', ...header });

    // ================================================================ Keepers
    await click('[data-add]');
    await waitFor('panel');
    await shot('05-panel-new');
    await fillKeeper({ name: 'Work email', username: 'crocstar@example.com', password: 'Tr0pic@l-River-91', notes: 'Recovery code: 4471-2290\nSecurity question: first pet', logo: tile('#1d6fe0', '#fff', 'W') });
    await shot('06-panel-filled', {
      logo: '#logo-pick',
      name: '#k-name',
      loadlogo: '#logo-load',
      user: '#k-username',
      copyuser: '[data-copy="k-username"]',
      pass: '#k-password',
      eye: '[data-toggle="k-password"]',
      copypass: '[data-copy="k-password"]',
      notes: '#k-notes',
      save: '#k-save',
      cancel: '#k-cancel',
    });
    await submit('keeper-form');
    await waitFor('panel', false);
    await addKeeper({ name: 'Bank', username: 'crocstar.swamp', password: 'v3ry-s3cret-bank', logo: tile('#0c2f1a', '#7fffb6', 'B') });
    await addKeeper({ name: 'Streaming', username: 'crocstar@example.com', password: 'popcorn!night', logo: tile('#e23d4b', '#fff', 'S') });
    await addKeeper({ name: 'Cloud drive', username: 'crocstar@example.com', password: 'Sky-Files-2026', logo: tile('#f0a31c', '#fff', 'C') });
    await addKeeper({ name: 'Wi-Fi router', username: 'admin', password: 'router-pass-77' });
    await addKeeper({ name: 'Gym portal', username: 'croc.star', password: 'lift-heavy-44' });
    await sleep(3200); // let the "Keeper added" message go away
    const gridMarks = {
      brand: '#btn-settings',
      count: '#keeper-count',
      sechead: '#sec-keepers .sec-head',
      card: '.card[data-keeper]',
      copyuser: '.card[data-keeper] [aria-label="Copy username"]',
      copypass: '.card[data-keeper] [aria-label="Copy password"]',
      newtile: '.card-add',
      fab: '#fab',
      ...header,
    };
    await shot('07-grid', gridMarks);

    await click('.card[data-keeper] [aria-label="Copy password"]');
    await until(`return !document.getElementById('toast').hidden;`, 'copied message');
    await shot('08-copied', { copypass: '.card[data-keeper] [aria-label="Copy password"]', toast: '#toast' }, 450);
    await clipboard.clear();
    await sleep(3200);

    await rightClick(await cardSel('Bank'));
    await waitFor('ctx');
    await shot('19-keeper-menu', { ctx: '#ctx', card: await cardSel('Bank') }, 500);
    await key('Escape');

    await click('.card[data-keeper]');
    await waitFor('panel');
    await set('k-notes', 'Recovery code: 4471-2290\nSecurity question: first pet\nNew phone number added in March');
    await click('#k-cancel');
    await waitFor('discard-bar');
    await shot('09-discard', { bar: '#discard-bar', keep: '#discard-no', discard: '#discard-yes', del: '#k-delete' });
    await click('#discard-yes');
    await waitFor('panel', false);

    await click(await cardSel('Gym portal'));
    await waitFor('panel');
    await click('#k-delete');
    await waitFor('confirm-modal');
    await shot('10-delete', { modal: '#confirm-modal', no: '#confirm-no', yes: '#confirm-yes' });
    await click('#confirm-no');
    await click('#panel-close');
    await waitFor('panel', false);

    // ================================================================ Create Backup
    const backupFile = path.join(work, 'CrockyPass Backup.crocky');
    nextSavePath = backupFile;
    await click('#btn-share');
    await waitFor('share-modal');
    await set('share-password', MASTER);
    const shareMarks = { modal: '#share-modal', what: '#share-what', points: '.modal-points', pw: '#share-password', create: '#share-create' };
    await shot('11-share', shareMarks);
    await set('share-password', 'Swamp-Guard-Lantern');
    await submit('share-step-1');
    await until(`return !document.getElementById('share-error').hidden;`, 'wrong password on backup');
    await shot('12-share-wrong', { error: '#share-error' });
    await set('share-password', MASTER);
    await submit('share-step-1');
    await waitFor('share-step-2');
    await shot('13-share-saved', { saved: '.saved-file', done: '#share-done' });
    await click('#share-done');

    // ================================================================ Load Crocky
    const now = Date.now();
    const teamFile = path.join(work, 'Team Keepers.crocky');
    const teamKeeper = (id, name, username, password) => ({ id, name, username, password, notes: '', logo: '', egger: '', createdAt: now, updatedAt: now });
    fs.writeFileSync(teamFile, createShareFile({ keepers: [teamKeeper('team-printer-0001', 'Office printer', 'frontdesk', 'print-4-all'), teamKeeper('team-calendar-0002', 'Shared calendar', 'team@example.com', 'meet-at-nine')], eggers: [] }));
    nextOpenPath = teamFile;
    await click('#btn-load');
    await until(`return document.querySelectorAll('.card[data-keeper]').length === 8;`, 'team Keepers loaded');
    await shot('14-load', { load: '#btn-load', toast: '#toast', count: '#keeper-count' }, 700);
    await sleep(3200);

    // ================================================================ Eggers
    await click('#fab');
    await waitFor('fab-menu');
    await shot('20-plus-menu', { fab: '#fab', keeper: '#fab-keeper', group: '#fab-group' }, 500);
    await click('#fab-group');
    await waitFor('group-modal');
    await set('group-name', 'Work');
    await click('#group-colors .swatch:nth-child(3)');
    await js(`
      const want = ['Work email', 'Cloud drive', 'Office printer', 'Shared calendar'];
      for (const row of document.querySelectorAll('#group-pick .pick')) if (want.some((w) => row.textContent.includes(w))) row.querySelector('input').click();
    `);
    await shot('21-new-egger', { modal: '#group-modal', name: '#group-name', colors: '#group-colors', pick: '#group-pick', save: '#group-save' });
    await submit('group-form');
    await until(`return document.querySelectorAll('.egg').length === 1;`, 'first Egger');
    await sleep(3200);

    // a Keeper dropped on another Keeper: a new Egger
    const streaming = await cardSel('Streaming');
    const router = await cardSel('Wi-Fi router');
    let at = await carry(streaming, router, 26, 30);
    await shot('22-drag-merge', { target: router, ghost: '.drag-ghost' }, 350);
    await pointer('pointerup', at.x, at.y);
    await waitFor('group-modal');
    await set('group-name', 'Home');
    await click('#group-colors .swatch:nth-child(6)');
    await shot('23-name-egger', { modal: '#group-modal', name: '#group-name', colors: '#group-colors', save: '#group-save' });
    await submit('group-form');
    await waitFor('group-modal', false);

    // an image for the Work Egger
    const workEgg = await eggSel('Work');
    const homeEgg = await eggSel('Home');
    await click(workEgg);
    await waitFor('egger-modal');
    await click('#egger-logo');
    await giveFile('egger-logo-file', tile('#1d6fe0', '#fff', 'W'));
    await until(`return !!document.querySelector('.egg .egg-logo img');`, 'Egger image');
    await click('#egger-modal [data-close-modal]');
    await waitFor('egger-modal', false);
    await sleep(3200);
    await shot('24-board', {
      brand: '#btn-settings',
      count: '#keeper-count',
      seceggers: '#sec-eggers .sec-head',
      egg: workEgg,
      eggcount: workEgg + ' .egg-count',
      egglogo: workEgg + ' .egg-logo',
      egg2: homeEgg,
      seckeepers: '#sec-keepers .sec-head',
      card: '.card[data-keeper]',
      fab: '#fab',
    });

    // a Keeper carried onto an Egger
    at = await carry(await cardSel('Gym portal'), homeEgg, 0, 40);
    await shot('25-drag-into', { target: homeEgg, ghost: '.drag-ghost' }, 350);
    await key('Escape');
    await pointer('pointerup', at.x, at.y);
    await sleep(300);

    // the opened Egger
    await click(workEgg);
    await waitFor('egger-modal');
    await shot('26-egger-open', {
      modal: '#egger-modal',
      name: '#egger-rename',
      logo: '#egger-logo',
      close: '#egger-modal [data-close-modal]',
      row: '.erow',
      copyuser: '.erow [aria-label="Copy username"]',
      copypass: '.erow [aria-label="Copy password"]',
      out: '.erow [aria-label="Take out of this Egger"]',
      add: '#egger-add',
      share: '#egger-share',
      brk: '#egger-break',
    });
    await click('#egger-modal [data-close-modal]');
    await waitFor('egger-modal', false);

    await rightClick(homeEgg);
    await waitFor('ctx');
    await shot('27-egger-menu', { ctx: '#ctx', egg: homeEgg }, 500);
    await key('Escape');

    // press and hold: Break it like The Beatles?
    const h = await rect(homeEgg);
    await pointer('pointerdown', h.x, h.y);
    await sleep(900);
    await pointer('pointerup', h.x, h.y);
    await waitFor('break-modal');
    await shot('28-break-it', { modal: '#break-modal', no: '#break-no', yes: '#break-yes' });
    await click('#break-yes');
    await until(`return document.querySelectorAll('.egg').length === 1;`, 'Egger broken');
    await shot('29-broken', { toast: '#toast', seckeepers: '#sec-keepers .sec-head' }, 700);
    await key('Z', ['control']);
    await until(`return document.querySelectorAll('.egg').length === 2;`, 'Ctrl+Z');
    await shot('30-undone', { toast: '#toast', egg: await eggSel('Home') }, 700);
    await sleep(3200);

    // a Crocky of one Egger
    await rightClick(await eggSel('Work'));
    await waitFor('ctx');
    await js(`Array.from(document.querySelectorAll('.ctx-item')).find((b) => b.textContent === 'Create Crocky').click();`);
    await waitFor('share-modal');
    await set('share-password', MASTER);
    await shot('31-share-egger', shareMarks);
    await click('#share-modal [data-close-modal]');
    await waitFor('share-modal', false);

    // ================================================================ Settings
    // "Start with Windows" only works in the installed app; here it is drawn the way the installed app shows it.
    const asInstalled = () =>
      js(`document.getElementById('set-autostart').disabled = false; document.getElementById('set-autostart-hint').textContent = 'CrockyPass waits in the tray, ready for your sign-in';`);
    const row = (id) => `document.getElementById('${id}').closest('.set-row')`;
    const settingsMarks = {
      modal: '#settings-modal',
      autolock: row('set-autolock'),
      minutes: '#set-minutes-row',
      syslock: row('set-syslock'),
      assistant: row('set-assistant'),
      pin: '#pin-form',
      note: '.set-note',
      autostart: row('set-autostart'),
      quit: '#set-quit',
      locknow: '#set-lock',
      done: '#settings-modal .btn-primary',
    };
    await click('#btn-settings');
    await waitFor('settings-modal');
    await sleep(400);
    await asInstalled();
    await shot('32-settings', settingsMarks);
    await click('#settings-modal .btn-primary');
    await waitFor('settings-modal', false);

    // ================================================================ locking, a second account from the backup
    powerMonitor.emit('lock-screen');
    await waitFor('view-auth');
    await shot('15-locked', { toast: '#toast' }, 1200);
    await sleep(3200);
    await set('auth-username', 'Croc Star');
    await set('auth-password', 'Swamp-Guard-Lantern');
    await click('#auth-submit');
    await until(`return !document.getElementById('auth-error').hidden;`, 'wrong password');
    await shot('16-wrong-password', { error: '#auth-error' });

    await click('#tab-register');
    await set('auth-username', 'River Friend');
    await set('auth-password', 'A-Different-Pass-55!');
    await set('auth-confirm', 'A-Different-Pass-55!');
    nextOpenPath = backupFile;
    await click('#file-pick');
    await until(`return !document.getElementById('file-clear').hidden;`, 'file chosen');
    await shot('17-register-file', { file: '#file-pick', clear: '#file-clear', submit: '#auth-submit' });
    await click('#auth-submit');
    await waitFor('view-app');
    await shot('18-register-file-done', { toast: '#toast', count: '#keeper-count' }, 700);
    await click('#btn-lock');
    await waitFor('view-auth');

    await click('#tab-login');
    await set('auth-username', 'Croc Star');
    await set('auth-password', MASTER);
    await click('#auth-submit');
    await waitFor('view-app');
    await sleep(600);

    // ================================================================ Instant PIN and Crockstar
    const crockstar = () => BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed());
    await click('#btn-settings');
    await waitFor('settings-modal');
    await set('pin-input', PIN);
    await submit('pin-form');
    await until(`return !document.getElementById('pin-clear').hidden;`, 'PIN saved');
    await click('#set-assistant');
    for (let i = 0; i < 100 && !crockstar(); i++) await sleep(50);
    if (!crockstar()) throw new Error('Crockstar did not appear');
    await sleep(400);
    await asInstalled();
    await shot('33-settings-pin', settingsMarks, 2900);
    await click('#settings-modal .btn-primary');
    await waitFor('settings-modal', false);

    const aw = crockstar();
    const awc = aw.webContents;
    if (awc.isLoading()) await new Promise((r) => awc.once('did-finish-load', r));
    awc.on('console-message', (e) => {
      if (e.level === 'error' || e.level === 'warning') console.log('crockstar:', e.message);
    });
    awc.setBackgroundThrottling(false);
    aw.setIgnoreMouseEvents(true);
    awc.debugger.attach('1.3');
    await awc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 2, mobile: false });
    await awc.debugger.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await sleep(600);
    const ajs = (code) => run(awc, code);
    const ashot = async (name, wait = 600) => {
      await sleep(wait);
      const { data } = await awc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
      taken.push(name);
      console.log('shot', name, JSON.stringify(aw.getBounds()));
    };
    const faceClick = async () => {
      const f = await rect('#face', awc);
      mouse(awc, 'mouseDown', f.x, f.y);
      mouse(awc, 'mouseUp', f.x, f.y);
      await sleep(500);
    };
    const typePin = async (digits) => {
      for (const d of digits) await ajs(`document.querySelector('[data-key="${d}"]').click();`);
      for (let i = 0; i < 100 && (await ajs(`return document.getElementById('pin-dots').classList.contains('is-busy');`)); i++) await sleep(50);
      await sleep(200);
    };
    const rows = (n) => (async () => {
      for (let i = 0; i < 100 && (await ajs(`return document.querySelectorAll('#list .row').length;`)) !== n; i++) await sleep(50);
    })();

    await ashot('40-crockstar-face');
    await faceClick();
    await ashot('41-crockstar-pin');
    await typePin('1111');
    await ashot('42-crockstar-wrong-pin', 300);
    await typePin(PIN);
    await rows(8);
    await ashot('43-crockstar-list');
    await ajs(`const q = document.getElementById('q'); q.value = 'crocstar'; q.dispatchEvent(new Event('input', { bubbles: true }));`);
    await rows(4);
    await ashot('44-crockstar-search');
    await ajs(`Array.from(document.querySelectorAll('#list .row')).find((r) => r.textContent.includes('Bank')).querySelector('.row-main').click();`);
    for (let i = 0; i < 100 && !(await ajs(`return !!document.querySelector('.secret');`)); i++) await sleep(50);
    await ashot('45-crockstar-password');
    await ajs(`const q = document.getElementById('q'); q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true }));`);
    await ajs(`document.getElementById('chip-groups').click();`);
    for (let i = 0; i < 100 && (await ajs(`return document.querySelectorAll('#list .egg-row').length;`)) !== 2; i++) await sleep(50);
    await ashot('46-crockstar-groups');
    await ajs(`document.querySelector('#list .egg-row .row-main').click();`);
    for (let i = 0; i < 100 && (await ajs(`return document.querySelectorAll('#list .row:not(.egg-row)').length;`)) !== 4; i++) await sleep(50);
    await ashot('47-crockstar-group-open');
    await faceClick();
    await faceClick();
    for (let i = 0; i < 5; i++) await typePin('0000');
    await ashot('48-crockstar-blocked');
    await faceClick();

    fs.writeFileSync(path.join(out, 'boxes.js'), 'window.SHOT_BOXES = ' + JSON.stringify(boxes) + ';\n');
    console.log('\n' + taken.length + ' screenshots written to ' + out);
  } catch (e) {
    console.log('CAPTURE FAILED after ' + taken.length + ' screenshots:', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
  clearTimeout(giveUp);
  await clipboard.clear();
  process.on('exit', () => {
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      console.log('The example data folder could not be removed: ' + work);
    }
  });
  app.exit(process.exitCode || 0);
});
