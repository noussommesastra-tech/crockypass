// End-to-end smoke test: drives the real app window against a throwaway data folder.
//   npx electron scripts/smoke.js [outDir]
'use strict';
const { app, BrowserWindow, dialog } = require('electron');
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
    await click('#btn-lock');
  } catch (e) {
    check('smoke test ran to the end', false, String(e && e.stack ? e.stack : e));
  }

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? '\n' + failed.length + ' CHECK(S) FAILED' : '\nALL ' + results.length + ' CHECKS PASSED');
  console.log('screenshots: ' + out);
  app.exit(failed.length ? 1 : 0);
});
