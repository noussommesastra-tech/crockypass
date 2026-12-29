// End-to-end smoke test: drives the real app window against a throwaway data folder.
//   npx electron scripts/smoke.js [outDir]
'use strict';
const { app, BrowserWindow, dialog, clipboard } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const out = process.env.CROCKY_SMOKE_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'crocky-smoke-'));
const dataDir = path.join(out, 'userData');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);

require(process.env.CROCKY_SMOKE_MAIN || '../src/main/main.js');

// File dialogs are answered by the test instead of a person.
let nextSavePath = null;
let nextOpenPath = null;
dialog.showSaveDialog = async () => (nextSavePath ? { canceled: false, filePath: nextSavePath } : { canceled: true });
dialog.showOpenDialog = async () => (nextOpenPath ? { canceled: false, filePaths: [nextOpenPath] } : { canceled: true, filePaths: [] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond, extra });
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (extra ? '  ' + extra : ''));
}

app.whenReady().then(async () => {
  let win;
  for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(50);
  const wc = win.webContents;
  if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
  wc.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') check('no renderer errors', false, e.message);
  });
  await sleep(700);

  const js = (code) => wc.executeJavaScript(`(async () => { ${code} })()`, true);
  const shot = async (name) => {
    await sleep(650);
    fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG());
  };
  const set = (id, value) => js(`const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true }));`);
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click();`);
  const visible = (id) => js(`return !document.getElementById(${JSON.stringify(id)}).hidden;`);
  const waitFor = async (id, want = true) => {
    for (let i = 0; i < 200; i++) {
      if ((await visible(id)) === want) return true;
      await sleep(50);
    }
    return false;
  };
  const count = () => js(`return document.querySelectorAll('.card:not(.card-add)').length;`);
  const waitText = async (sel, part) => {
    for (let i = 0; i < 200; i++) {
      const t = await js(`const e = document.querySelector(${JSON.stringify(sel)}); return e && !e.hidden ? e.textContent : '';`);
      if (t.includes(part)) return t;
      await sleep(50);
    }
    return '';
  };
  const text = (sel) => js(`const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.textContent : null;`);

  try {
    await shot('01-signin');

    // ---- register
    await click('#tab-register');
    await set('auth-username', 'Crocky');
    await set('auth-password', 'Swamp-Guard-2026!');
    await set('auth-confirm', 'nope');
    await click('#auth-submit');
    check('mismatched confirmation is rejected', (await text('#auth-error')).includes('do not match'));
    await set('auth-confirm', 'Swamp-Guard-2026!');
    await shot('02-register');
    await click('#auth-submit');
    check('register opens the app', await waitFor('view-app'));
    await shot('03-empty');

    // ---- add keepers (the first one with a logo, through the real file input)
    const addKeeper = async (k) => {
      await click('[data-add]');
      await set('k-name', k.name);
      await set('k-username', k.username);
      await set('k-password', k.password);
      await set('k-notes', k.notes || '');
      if (k.logoSvg) {
        await js(`
          const dt = new DataTransfer();
          dt.items.add(new File([${JSON.stringify(k.logoSvg)}], 'logo.svg', { type: 'image/svg+xml' }));
          const input = document.getElementById('logo-file');
          input.files = dt.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        `);
        for (let i = 0; i < 60 && !(await visible('logo-img')); i++) await sleep(50);
      }
      if (k.shot) await shot(k.shot);
      await js(`document.getElementById('keeper-form').requestSubmit();`);
      await waitFor('panel', false);
    };
    const tile = (bg, fg, letter) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" rx="56" fill="${bg}"/><text x="128" y="172" font-family="Segoe UI" font-size="140" font-weight="700" text-anchor="middle" fill="${fg}">${letter}</text></svg>`;
    await addKeeper({ name: 'Work email', username: 'crocky@example.com', password: 'Tr0pic@l-River-91', notes: 'Recovery code: 4471-2290\nSecurity question: first pet', logoSvg: tile('#1d6fe0', '#fff', 'M'), shot: '04-panel' });
    await addKeeper({ name: 'Bank', username: 'crocky.swamp', password: 'v3ry-s3cret-bank', logoSvg: tile('#0c2f1a', '#7fffb6', 'B') });
    await addKeeper({ name: 'Streaming', username: 'crocky@example.com', password: 'popcorn!night', logoSvg: tile('#e23d4b', '#fff', 'S') });
    await addKeeper({ name: 'Wi-Fi router', username: 'admin', password: 'router-pass-77' });
    check('four Keepers shown', (await js(`return document.querySelectorAll('.card:not(.card-add)').length;`)) === 4);
    check('logo stored as a re-encoded image', await js(`return !!document.querySelector('.card-logo img') && document.querySelector('.card-logo img').src.startsWith('data:image/');`));
    await shot('05-keepers');

    // ---- disk: nothing readable
    const vaultDir = path.join(dataDir, 'vaults');
    const files = fs.readdirSync(vaultDir);
    const raw = fs.readFileSync(path.join(vaultDir, files[0]));
    const leaks = ['Crocky', 'crocky', 'Tr0pic', 'router-pass', 'Work email', 'Recovery', 'keepers'].filter((s) => raw.includes(Buffer.from(s)));
    check('vault file on disk has no readable text', files.length === 1 && leaks.length === 0, files[0] + ' ' + raw.length + ' bytes ' + leaks.join(','));

    // ---- edit + discard guard
    await click('.card');
    await waitFor('panel');
    check('panel loads the stored password', (await js(`return document.getElementById('k-password').value;`)) === 'Tr0pic@l-River-91');
    await set('k-notes', 'changed');
    await click('#k-cancel');
    check('unsaved changes ask before discarding', await visible('discard-bar'));
    await click('#discard-yes');
    await waitFor('panel', false);

    // ---- share: save a .crocky file
    const shareFile = path.join(out, 'My Keepers.crocky');
    fs.rmSync(shareFile, { force: true });
    nextSavePath = path.join(out, 'My Keepers'); // no extension on purpose: the app must add it
    await click('#btn-share');
    await set('share-password', 'wrong-password');
    await js(`document.getElementById('share-step-1').requestSubmit();`);
    for (let i = 0; i < 100 && !(await visible('share-error')); i++) await sleep(50);
    check('sharing needs the right password', (await visible('share-error')) && !fs.existsSync(shareFile));
    await shot('06-share');
    await set('share-password', 'Swamp-Guard-2026!');
    await js(`document.getElementById('share-step-1').requestSubmit();`);
    await waitFor('share-step-2');
    const shared = fs.existsSync(shareFile) ? fs.readFileSync(shareFile) : Buffer.alloc(0);
    const shareLeaks = ['Crocky', 'crocky', 'Tr0pic', 'router-pass', 'Work email', 'Recovery', 'keepers'].filter((s) => shared.includes(Buffer.from(s)));
    check('.crocky share file written, nothing readable inside', shared.length > 200 && shareLeaks.length === 0, shared.length + ' bytes ' + shareLeaks.join(','));
    check('share dialog shows the saved file name', (await text('#share-file-name')) === 'My Keepers.crocky');
    await shot('07-share-saved');
    await click('#share-done');

    // ---- Load Crocky inside the open vault
    nextOpenPath = shareFile;
    await click('#btn-load');
    check('loading the same file twice adds nothing', (await waitText('#toast', 'Nothing new')) !== '' && (await count()) === 4);
    await click('.card');
    await waitFor('panel');
    await click('#k-delete');
    await click('#confirm-yes');
    for (let i = 0; i < 100 && (await count()) !== 3; i++) await sleep(50);
    check('a Keeper can be deleted', (await count()) === 3);
    await click('#btn-load');
    const loadedToast = await waitText('#toast', 'loaded from');
    check('Load Crocky brings back only the missing Keeper', (await count()) === 4 && loadedToast.includes('1 Keeper loaded') && loadedToast.includes('3 already here'), loadedToast);
    await shot('08-load-crocky');
    const damaged = path.join(out, 'damaged.crocky');
    fs.writeFileSync(damaged, shared.subarray(0, shared.length - 40));
    nextOpenPath = damaged;
    await click('#btn-load');
    check('a damaged .crocky file is rejected', (await waitText('#toast', 'incomplete or damaged')) !== '' && (await count()) === 4);
    nextOpenPath = path.join(vaultDir, files[0]);
    await click('#btn-load');
    check('an account vault is not accepted as a share file', (await waitText('#toast', 'account vault')) !== '' && (await count()) === 4);
    nextOpenPath = null;
    await click('#btn-load');
    await sleep(300);
    check('cancelling the file dialog changes nothing', (await count()) === 4);

    // ---- a .crocky file opened from Windows (double-click) reaches the app as an argument
    const deleteFirst = async () => {
      await click('.card');
      await waitFor('panel');
      await click('#k-delete');
      await click('#confirm-yes');
      for (let i = 0; i < 100 && (await count()) !== 3; i++) await sleep(50);
    };
    await deleteFirst();
    app.emit('second-instance', {}, ['CrockyPass.exe', shareFile], '');
    for (let i = 0; i < 100 && (await count()) !== 4; i++) await sleep(50);
    check('double-clicking a .crocky file loads it into the open vault', (await count()) === 4);
    app.emit('second-instance', {}, ['CrockyPass.exe', '--some-flag', path.join(out, 'missing.crocky'), __filename], '');
    await sleep(300);
    check('other arguments and missing files are ignored', (await count()) === 4);
    await deleteFirst(); // 3 left: the file opened while locked must bring the 4th back after sign-in

    // ---- lock, wrong password, right password
    await click('#btn-lock');
    check('lock returns to sign in', await waitFor('view-auth'));
    check('no Keeper left in the page after locking', (await js(`return document.querySelectorAll('.card').length + document.getElementById('k-password').value.length;`)) === 0);
    app.emit('second-instance', {}, ['CrockyPass.exe', shareFile], '');
    check('a .crocky file opened while locked waits for sign-in', (await waitText('#toast', 'Sign in or create an account to load My Keepers.crocky')) !== '');
    await set('auth-username', 'crocky');
    await set('auth-password', 'not-the-password');
    await click('#auth-submit');
    for (let i = 0; i < 200 && !(await visible('auth-error')); i++) await sleep(50);
    check('wrong password is rejected', (await text('#auth-error')) === 'Wrong username or password');
    await shot('09-wrong-password');
    await set('auth-password', 'Swamp-Guard-2026!');
    await click('#auth-submit');
    check('right password unlocks', await waitFor('view-app'));
    for (let i = 0; i < 100 && (await count()) !== 4; i++) await sleep(50);
    check('data survives lock/unlock and the waiting file is loaded after sign-in', (await count()) === 4, await text('#toast'));
    await click('#btn-lock');
    await waitFor('view-auth');

    // ---- second person creates an account from the .crocky file
    await click('#tab-register');
    await set('auth-username', 'Second Person');
    await set('auth-password', 'A-Different-Pass-55');
    await set('auth-confirm', 'A-Different-Pass-55');
    nextOpenPath = damaged;
    await click('#file-pick');
    check('damaged file is rejected on the register screen', (await waitText('#auth-error', 'incomplete or damaged')) !== '');
    nextOpenPath = shareFile;
    await click('#file-pick');
    check('register screen shows the chosen file', (await waitText('#file-title', 'My Keepers.crocky')) !== '' && (await text('#file-sub')).includes('4 Keepers'));
    await shot('10-register-with-file');
    await click('#auth-submit');
    check('second account opens', await waitFor('view-app'));
    check('second account received the 4 Keepers', (await count()) === 4);
    check('two separate vault files', fs.readdirSync(vaultDir).filter((f) => f.endsWith('.crocky')).length === 2);
    await click('#btn-lock');
    await waitFor('view-auth');

    // ---- a third account without a file starts empty
    await click('#tab-register');
    await set('auth-username', 'Third Person');
    await set('auth-password', 'Yet-Another-Pass-77');
    await set('auth-confirm', 'Yet-Another-Pass-77');
    await click('#auth-submit');
    await waitFor('view-app');
    check('an account created without a file starts empty', (await count()) === 0 && (await visible('empty')));

    // ================= Eggers, drag and drop, settings and Crockstar (third account) =================
    const { readShareFile } = require('../src/main/vault');
    const eggs = () => js(`return document.querySelectorAll('.egg').length;`);
    const rect = (sel, target = wc) =>
      target.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; })()`, true);
    const mouse = (target, type, x, y) => target.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    const dragTo = async (from, to, shiftX = 0) => {
      const a = await rect(from);
      const b = await rect(to);
      mouse(wc, 'mouseMove', a.x, a.y);
      mouse(wc, 'mouseDown', a.x, a.y);
      for (let i = 1; i <= 8; i++) {
        mouse(wc, 'mouseMove', a.x + ((b.x + shiftX - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
        await sleep(30);
      }
      mouse(wc, 'mouseUp', b.x + shiftX, b.y);
      await sleep(400);
    };
    const hold = async (sel, ms) => {
      const a = await rect(sel);
      mouse(wc, 'mouseMove', a.x, a.y);
      mouse(wc, 'mouseDown', a.x, a.y);
      await sleep(ms);
      mouse(wc, 'mouseUp', a.x, a.y);
      await sleep(300);
    };
    const rightClick = (sel) =>
      js(`const e = document.querySelector(${JSON.stringify(sel)}); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20 }));`);
    const names = (sel) => js(`return Array.from(document.querySelectorAll(${JSON.stringify(sel)}), (e) => e.textContent);`);

    await addKeeper({ name: 'Facebook Ana', username: 'ana@example.com', password: 'fb-ana-pass-1', logoSvg: tile('#1877f2', '#fff', 'f') });
    await addKeeper({ name: 'Facebook Luis', username: 'luis@example.com', password: 'fb-luis-pass-2' });
    await addKeeper({ name: 'Bank admin4', username: 'admin4@example.com', password: 'bank-admin4-pass' });
    await addKeeper({ name: 'Bank cashier', username: 'cashier@example.com', password: 'bank-cashier-pass' });
    check('four loose Keepers, no Eggers section yet', (await count()) === 4 && !(await visible('sec-eggers')));

    // ---- the + button offers Keeper or Group
    await click('#fab');
    check('the + button opens a menu with Keeper and Group', (await visible('fab-menu')) && (await names('.fab-item strong')).join() === 'Keeper,Group');
    await shot('20-plus-menu');
    await click('#fab-group');
    check('Group opens the New Egger dialog', await waitFor('group-modal'));
    await set('group-name', 'Facebook users');
    await click('#group-colors .swatch:nth-child(3)');
    await js(`const boxes = document.querySelectorAll('#group-pick input'); boxes[0].click(); boxes[1].click();`);
    await shot('21-new-egger');
    await js(`document.getElementById('group-form').requestSubmit();`);
    for (let i = 0; i < 100 && (await eggs()) !== 1; i++) await sleep(50);
    check('an Egger is created with the chosen Keepers', (await eggs()) === 1 && (await count()) === 2 && (await text('.egg-count')) === '2' && (await text('#keeper-count')).includes('4 Keepers · 1 Egger'));
    check('the Egger shows its color', await js(`return !!document.querySelector('.egg .egg-tint');`));

    // ---- drag a Keeper onto another Keeper: a new Egger, named right away
    await dragTo('.card[data-keeper]:nth-of-type(1)', '.card[data-keeper]:nth-of-type(2)');
    check('dropping a Keeper on a Keeper makes an Egger and asks for its name', (await waitFor('group-modal')) && (await text('#group-title')) === 'Name your new Egger' && (await eggs()) === 2);
    await set('group-name', 'Bank');
    await js(`document.getElementById('group-form').requestSubmit();`);
    await waitFor('group-modal', false);
    check('with every Keeper inside an Egger only the Eggers section shows', (await count()) === 0 && !(await visible('sec-keepers')) && (await names('.egg-name')).join() === 'Facebook users,Bank');
    await shot('22-eggers-only');

    // ---- open an Egger: frosted popup with its Keepers
    await click('.egg:nth-child(2)');
    check('clicking an Egger opens its Keepers', (await waitFor('egger-modal')) && (await text('#egger-name')) === 'Bank' && (await names('.erow strong')).join() === 'Bank admin4,Bank cashier');
    check('the opened egg is cracked on the shelf', await js(`return document.querySelector('.egg:nth-child(2) .egg-art').classList.contains('egg-art-broken');`));
    await shot('23-egger-open');
    await js(`
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(tile('#0c2f1a', '#7fffb6', 'B'))}], 'bank.svg', { type: 'image/svg+xml' }));
      const input = document.getElementById('egger-logo-file');
      document.getElementById('egger-logo').click();
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    `);
    for (let i = 0; i < 100 && !(await js(`return !!document.querySelector('.egg:nth-child(2) .egg-logo img');`)); i++) await sleep(50);
    check('an image added to the Egger shows as a small badge on the egg', await js(`return !!document.querySelector('.egg:nth-child(2) .egg-logo img');`));
    await click('.erow:nth-child(2) .icon-btn[title="Take out of this Egger"]');
    for (let i = 0; i < 100 && (await count()) !== 1; i++) await sleep(50);
    check('a Keeper can be taken out of an Egger', (await count()) === 1 && (await names('.erow strong')).join() === 'Bank admin4');
    await click('#egger-modal [data-close-modal]');
    await waitFor('egger-modal', false);
    await shot('24-eggers-and-keepers');

    // ---- drag a loose Keeper onto an Egger
    await dragTo('.card[data-keeper]', '.egg:nth-child(1)');
    check('dropping a Keeper on an Egger puts it inside', (await count()) === 0 && (await names('.egg-count')).join() === '3,1');

    // ---- press and hold: Break it like The Beatles?
    await hold('.egg:nth-child(1)', 900);
    check('holding an Egger asks to break it', (await waitFor('break-modal')) && (await text('#break-title')) === 'Break it like The Beatles?' && (await names('#break-modal .btn')).join() === 'Nah!,Yes Sir!');
    await shot('25-break-it');
    await click('#break-no');
    await sleep(200);
    check('Nah! leaves the Egger alone', !(await visible('break-modal')) && !(await visible('egger-modal')) && (await eggs()) === 2);
    await hold('.egg:nth-child(1)', 900);
    await waitFor('break-modal');
    await click('#break-yes');
    for (let i = 0; i < 100 && (await eggs()) !== 1; i++) await sleep(50);
    check('Yes Sir! breaks the Egger and its Keepers go back to My Keepers', (await eggs()) === 1 && (await count()) === 3);
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Z', modifiers: ['control'] });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers: ['control'] });
    for (let i = 0; i < 100 && (await eggs()) !== 2; i++) await sleep(50);
    check('Ctrl+Z puts the broken Egger back together', (await eggs()) === 2 && (await count()) === 0 && (await names('.egg-count')).join() === '3,1', await text('#toast'));
    await click('.egg:nth-child(1)');
    await sleep(250);
    check('a short click still just opens the Egger', (await visible('egger-modal')) && !(await visible('break-modal')));
    await click('#egger-modal [data-close-modal]');

    // ---- right-click: rename, color, crocky
    await rightClick('.egg:nth-child(2)');
    check('right-click on an Egger offers rename, color and more', (await visible('ctx')) && (await names('.ctx-item span')).join() === 'Open,Rename,Change image,Remove image,Create Crocky,Break it');
    await shot('26-egger-menu');
    await click('#ctx .swatch:nth-child(5)');
    for (let i = 0; i < 60 && !(await js(`return !!document.querySelector('.egg:nth-child(2) .egg-tint');`)); i++) await sleep(50);
    check('the color changes from the right-click menu', await js(`return !!document.querySelector('.egg:nth-child(2) .egg-tint');`));
    await rightClick('.egg:nth-child(2)');
    await click('#ctx .ctx-item:nth-of-type(2)');
    await waitFor('group-modal');
    await set('group-name', 'Bank users');
    await js(`document.getElementById('group-form').requestSubmit();`);
    for (let i = 0; i < 60 && (await names('.egg-name'))[1] !== 'Bank users'; i++) await sleep(50);
    check('an Egger can be renamed', (await names('.egg-name')).join() === 'Facebook users,Bank users');

    // ---- a Crocky of one Egger carries only that Egger, and never the settings
    const eggFile = path.join(out, 'Facebook users.crocky');
    fs.rmSync(eggFile, { force: true });
    nextSavePath = eggFile;
    await rightClick('.egg:nth-child(1)');
    await js(`Array.from(document.querySelectorAll('.ctx-item')).find((b) => b.textContent === 'Create Crocky').click();`);
    await waitFor('share-modal');
    check('an Egger can be shared on its own', (await text('#share-title')) === 'Create a Crocky file' && (await text('#share-what')).includes('"Facebook users" and its 3 Keepers'));
    await set('share-password', 'Yet-Another-Pass-77');
    await js(`document.getElementById('share-step-1').requestSubmit();`);
    await waitFor('share-step-2');
    await click('#share-done');
    const eggShare = readShareFile(fs.readFileSync(eggFile));
    check('the Egger file holds that Egger and its Keepers only', eggShare.eggers.length === 1 && eggShare.eggers[0].name === 'Facebook users' && eggShare.keepers.length === 3 && eggShare.keepers.every((k) => k.egger === eggShare.eggers[0].id) && !('settings' in eggShare));
    check('the header button is now Create Backup', (await text('#btn-share')) === 'Create Backup' && (await text('#btn-load')) === 'Load Crocky');

    // ---- settings: auto-lock, Instant PIN, Crockstar
    await click('#btn-settings');
    check('clicking CrockyPass in the corner opens Settings', await waitFor('settings-modal'));
    check('auto-lock is on by default, 10 minutes', await js(`return document.getElementById('set-autolock').checked && document.getElementById('set-minutes').value === '10' && document.getElementById('set-minutes').max === '40';`));
    await js(`const r = document.getElementById('set-minutes'); r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true }));`);
    await sleep(250);
    check('the time can be raised up to 40 minutes', (await text('#set-lock-hint')) === 'Locks after 40 minutes without activity');
    await click('#set-autolock');
    await sleep(250);
    check('auto-lock can be switched off', (await text('#set-lock-hint')) === 'CrockyPass stays open until you lock it');
    const crockstar = () => BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed());
    await click('#set-assistant');
    await sleep(250);
    check('Crockstar asks for an Instant PIN first', !(await js(`return document.getElementById('set-assistant').checked;`)) && !crockstar());
    await set('pin-input', '48a27');
    check('the PIN field takes digits only', (await js(`return document.getElementById('pin-input').value;`)) === '4827');
    await js(`document.getElementById('pin-form').requestSubmit();`);
    for (let i = 0; i < 100 && !crockstar(); i++) await sleep(50);
    check('setting the PIN turns Crockstar on: a floating window appears', !!crockstar() && (await js(`return document.getElementById('set-assistant').checked;`)));
    await shot('27-settings');
    await click('#settings-modal .btn-primary');
    const pinVault = fs.readdirSync(vaultDir).filter((f) => f.endsWith('.crocky')).map((f) => fs.readFileSync(path.join(vaultDir, f)));
    check('the PIN is not readable anywhere on disk', !pinVault.some((b) => b.includes(Buffer.from('4827'))) && !fs.readFileSync(path.join(dataDir, 'prefs.json'), 'utf8').includes('4827'));

    // ---- Crockstar: the floating croc
    const aw = crockstar();
    const awc = aw.webContents;
    if (awc.isLoading()) await new Promise((r) => awc.once('did-finish-load', r));
    awc.on('console-message', (e) => {
      if (e.level === 'error' || e.level === 'warning') check('no Crockstar errors', false, e.message);
    });
    await sleep(500);
    const ajs = (code) => awc.executeJavaScript(`(async () => { ${code} })()`, true);
    const ashot = async (name) => {
      await sleep(500);
      fs.writeFileSync(path.join(out, name + '.png'), (await awc.capturePage()).toPNG());
    };
    const faceClick = async () => {
      const f = await rect('#face', awc);
      mouse(awc, 'mouseDown', f.x, f.y);
      mouse(awc, 'mouseUp', f.x, f.y);
      await sleep(450);
    };
    const typePin = async (digits) => {
      for (const d of digits) await ajs(`document.querySelector('[data-key="${d}"]').click();`);
      for (let i = 0; i < 100 && (await ajs(`return document.getElementById('pin-dots').classList.contains('is-busy');`)); i++) await sleep(50);
      await sleep(150);
    };
    const avisible = (id) => ajs(`return !document.getElementById(${JSON.stringify(id)}).hidden;`);
    const small = aw.getBounds();
    check('Crockstar is a small always-on-top window', aw.isAlwaysOnTop() && small.width === 84 && small.height === 84 && aw.isVisible());
    await ashot('28-crockstar-face');
    await faceClick();
    check('a click on the croc opens the PIN pad', aw.getBounds().height > 400 && (await avisible('view-pin')));
    await ashot('29-crockstar-pin');
    check('nothing is listed before the PIN', (await ajs(`const r = await window.crockstar.list('', ''); return r.ok;`)) === false);
    await typePin('1111');
    check('a wrong PIN is rejected', (await avisible('view-pin')) && (await ajs(`return document.getElementById('pin-hint').textContent;`)).includes('Wrong PIN. 4 tries left'));
    await typePin('4827');
    check('the right PIN opens the search', await avisible('view-open'));
    for (let i = 0; i < 60 && (await ajs(`return document.querySelectorAll('#list .row').length;`)) !== 4; i++) await sleep(50);
    check('every Keeper is listed, without passwords', (await ajs(`return document.querySelectorAll('#list .row').length;`)) === 4 && !(await ajs(`return document.getElementById('list').textContent;`)).includes('pass'));
    await ashot('30-crockstar-list');
    await ajs(`const q = document.getElementById('q'); q.value = 'admin4'; q.dispatchEvent(new Event('input', { bubbles: true }));`);
    for (let i = 0; i < 60 && (await ajs(`return document.querySelectorAll('#list .row').length;`)) !== 1; i++) await sleep(50);
    check('typing part of an email narrows the list', (await ajs(`return Array.from(document.querySelectorAll('#list .row strong'), (e) => e.textContent).join();`)) === 'Bank admin4');
    await ajs(`document.querySelector('#list .row-main').click();`);
    for (let i = 0; i < 60 && !(await ajs(`return !!document.querySelector('.secret');`)); i++) await sleep(50);
    check('clicking the match shows the password in clear text', (await ajs(`return Array.from(document.querySelectorAll('.secret-line span'), (e) => e.textContent).join('|');`)) === 'admin4@example.com|bank-admin4-pass');
    await ashot('31-crockstar-password');
    await ajs(`document.querySelectorAll('.secret-line .icon-btn')[1].click();`);
    let copied = '';
    for (let i = 0; i < 60 && !copied.includes('copied'); i++) {
      copied = await ajs(`return document.getElementById('status').textContent;`);
      await sleep(50);
    }
    check('the password is copied from Crockstar', copied.includes('Password copied') && (await clipboard.readText()) === 'bank-admin4-pass', copied);
    await clipboard.clear();
    await ajs(`document.getElementById('chip-groups').click();`);
    for (let i = 0; i < 60 && (await ajs(`return document.querySelectorAll('#list .egg-row').length;`)) !== 2; i++) await sleep(50);
    check('Show groups lists the Eggers', (await ajs(`return Array.from(document.querySelectorAll('#list .egg-row strong'), (e) => e.textContent).join();`)) === 'Facebook users,Bank users');
    await ashot('32-crockstar-groups');
    await ajs(`document.querySelector('#list .egg-row .row-main').click();`);
    for (let i = 0; i < 60 && (await ajs(`return document.querySelectorAll('#list .row:not(.egg-row)').length;`)) !== 3; i++) await sleep(50);
    check('a group opens to its own Keepers', (await ajs(`return document.querySelectorAll('#list .row:not(.egg-row)').length;`)) === 3);
    await faceClick();
    check('closing the panel shrinks back to the croc and forgets everything', aw.getBounds().height === 84 && (await ajs(`return document.getElementById('list').children.length;`)) === 0 && (await ajs(`const r = await window.crockstar.reveal('x'); return r.code;`)) === 'LOCKED');
    const back = aw.getBounds();
    check('the croc stays exactly where it was', back.x === small.x && back.y === small.y);

    await ajs(`await window.crockstar.drag(true);`);
    await sleep(120);
    await ajs(`await window.crockstar.drag(false);`);
    const savedPrefs = JSON.parse(fs.readFileSync(path.join(dataDir, 'prefs.json'), 'utf8'));
    check('where the croc was dropped is remembered', savedPrefs.assistant === true && savedPrefs.pos && Number.isFinite(savedPrefs.pos.x) && aw.getBounds().width === 84);

    // ---- the main window locked: Crockstar still opens with the PIN
    await click('#btn-lock');
    check('locking the main window still asks for the master password', await waitFor('view-auth'));
    await faceClick();
    await typePin('4827');
    for (let i = 0; i < 60 && (await ajs(`return document.querySelectorAll('#list .row').length;`)) !== 4; i++) await sleep(50);
    check('Crockstar opens with the PIN while the main window is locked', (await avisible('view-open')) && (await ajs(`return document.querySelectorAll('#list .row').length;`)) === 4);
    await faceClick();

    // ---- five wrong PINs block Crockstar until the master password is used
    await faceClick();
    for (let i = 0; i < 5; i++) await typePin('0000');
    check('five wrong PINs block Crockstar', (await avisible('view-blocked')) && (await ajs(`const r = await window.crockstar.unlock('4827'); return r.code;`)) === 'BLOCKED');
    await ashot('33-crockstar-blocked');
    await faceClick();
    await set('auth-username', 'third person');
    await set('auth-password', 'Yet-Another-Pass-77');
    await click('#auth-submit');
    check('signing in again works', await waitFor('view-app'));
    check('settings survive lock and sign-in', (await js(`document.getElementById('btn-settings').click(); await new Promise((r) => setTimeout(r, 200)); return !document.getElementById('set-autolock').checked && document.getElementById('set-minutes').value === '40' && document.getElementById('set-assistant').checked;`)) === true);
    await faceClick();
    await typePin('4827');
    check('the master password clears the PIN block', await avisible('view-open'));
    await faceClick();

    // ---- closing the window keeps CrockyPass in the tray while Crockstar is on
    win.close();
    await sleep(300);
    check('with Crockstar on, closing the window hides it instead of quitting', !win.isDestroyed() && !win.isVisible() && !aw.isDestroyed());
    app.emit('second-instance', {}, ['CrockyPass.exe'], '');
    await sleep(300);
    check('opening CrockyPass again brings the window back', win.isVisible());

    // ---- switching Crockstar off removes the croc
    await click('#set-assistant');
    for (let i = 0; i < 100 && crockstar(); i++) await sleep(50);
    check('switching Crockstar off removes the floating window', !crockstar());
    await click('#settings-modal .btn-primary');
    await click('#btn-lock');
  } catch (e) {
    check('smoke test ran to the end', false, String(e && e.stack ? e.stack : e));
  }

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? '\n' + failed.length + ' CHECK(S) FAILED' : '\nALL ' + results.length + ' CHECKS PASSED');
  console.log('screenshots: ' + out);
  app.exit(failed.length ? 1 : 0);
});
