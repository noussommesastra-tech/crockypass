'use strict';
const { app, BrowserWindow, ipcMain, dialog, clipboard, session, Menu, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const { Vault, VaultError, createShareFile, readShareFile } = require('./vault');

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const INDEX_FILE = path.join(RENDERER_DIR, 'index.html');
const CLIPBOARD_CLEAR_MS = 30000;
const MAX_SHARE_FILE = 64 * 1024 * 1024;
const SHARE_FILTERS = [{ name: 'CrockyPass share file', extensions: ['crocky'] }];

let win = null;
let vault = null;
let failedLogins = 0;
let clipboardTimer = null;
let clipboardSecret = null;
let incomingFile = null; // .crocky file opened from Windows (double-click), waiting to be loaded
let pendingImport = null; // share file chosen on the register screen, waiting for the account to be created

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    queueIncoming(findShareFileArg(argv));
  });
  app.whenReady().then(start);
}

function start() {
  vault = new Vault(path.join(app.getPath('userData'), 'vaults'));
  Menu.setApplicationMenu(null);

  // The app never talks to the network: block every request that is not a local file.
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const ok = /^(file|data|blob|devtools|chrome-extension):/i.test(details.url);
    cb({ cancel: !ok });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  incomingFile = findShareFileArg(process.argv);
  registerIpc();
  createWindow();

  // Lock automatically when Windows locks or sleeps.
  for (const evt of ['lock-screen', 'suspend']) {
    powerMonitor.on(evt, () => lockNow(true));
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 790,
    minWidth: 900,
    minHeight: 640,
    show: false,
    backgroundColor: '#f4fcf6',
    title: 'CrockyPass',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: 'rgba(0,0,0,0)', symbolColor: '#14532d', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  // Keep passwords out of screenshots and screen sharing.
  if (app.isPackaged) win.setContentProtection(true);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });
  win.loadFile(INDEX_FILE);
}

// A .crocky file double-clicked in Windows arrives as a command-line argument.
function findShareFileArg(argv) {
  for (const arg of Array.isArray(argv) ? argv.slice(1) : []) {
    if (typeof arg !== 'string' || arg.startsWith('-') || !/\.crocky$/i.test(arg)) continue;
    try {
      const file = path.resolve(arg);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      /* not a readable file: ignore */
    }
  }
  return null;
}

function queueIncoming(file) {
  if (!file) return;
  incomingFile = file;
  if (win && !win.isDestroyed()) win.webContents.send('share:incoming');
}

function lockNow(notify) {
  pendingImport = null;
  if (vault) vault.lock();
  if (notify && win && !win.isDestroyed()) win.webContents.send('vault:locked');
}

function clearClipboardIfOurs() {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = null;
  if (clipboardSecret !== null && clipboard.readText() === clipboardSecret) clipboard.clear();
  clipboardSecret = null;
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  lockNow(false);
  clearClipboardIfOurs();
});

// ---------------------------------------------------------------- IPC

function fromApp(event) {
  const frame = event.senderFrame;
  if (!win || !frame || event.sender !== win.webContents) return false;
  try {
    const url = new URL(frame.url);
    return url.protocol === 'file:' && path.resolve(decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1')) === path.resolve(INDEX_FILE);
  } catch {
    return false;
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromApp(event)) return { ok: false, code: 'DENIED', error: 'Not allowed' };
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      if (e instanceof VaultError) return { ok: false, code: e.code, error: e.message };
      console.error(channel, e);
      return { ok: false, code: 'ERROR', error: 'Something went wrong. Please try again.' };
    }
  });
}

function checkCredentials(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') throw new VaultError('INPUT', 'Missing username or password');
  const u = username.normalize('NFKC').trim();
  if (u.length < 3 || u.length > 64) throw new VaultError('INPUT', 'Username must be 3 to 64 characters');
  if (password.length < 8) throw new VaultError('INPUT', 'Password must be at least 8 characters');
  if (password.length > 1024) throw new VaultError('INPUT', 'Password is too long');
}

function registerIpc() {
  handle('auth:register', async ({ username, password, useShareFile } = {}) => {
    checkCredentials(username, password);
    if (useShareFile && !pendingImport) throw new VaultError('BADFILE', 'Choose the .crocky file again');
    const data = await vault.register(username, password, useShareFile ? pendingImport : { keepers: [] });
    pendingImport = null;
    return data;
  });

  handle('auth:login', async ({ username, password } = {}) => {
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      throw new VaultError('AUTH', 'Wrong username or password');
    }
    if (failedLogins > 2) await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (failedLogins - 3))));
    try {
      const data = await vault.login(username, password);
      failedLogins = 0;
      return data;
    } catch (e) {
      failedLogins++;
      throw e;
    }
  });

  handle('auth:lock', async () => {
    lockNow(false);
    return true;
  });

  handle('vault:save', async (data) => {
    vault.save(data);
    return true;
  });

  function readShareFileAt(file) {
    let blob;
    try {
      if (fs.statSync(file).size > MAX_SHARE_FILE) throw new VaultError('BADFILE', 'That file is too large to be a CrockyPass share file');
      blob = fs.readFileSync(file);
    } catch (e) {
      if (e instanceof VaultError) throw e;
      throw new VaultError('BADFILE', 'That file could not be read');
    }
    return { name: path.basename(file), data: readShareFile(blob) };
  }

  // Pick a .crocky share file and decrypt it. Returns null when the dialog is cancelled.
  async function pickShareFile() {
    const res = await dialog.showOpenDialog(win, { title: 'Load Crocky file', properties: ['openFile'], filters: SHARE_FILTERS });
    if (res.canceled || !res.filePaths.length) return null;
    return readShareFileAt(res.filePaths[0]);
  }

  // Share: write an encrypted one-time copy of the open vault to a .crocky file.
  handle('share:export', async ({ password, data } = {}) => {
    if (typeof password !== 'string' || !(await vault.verifyPassword(password))) {
      throw new VaultError('AUTH', 'Wrong password');
    }
    const res = await dialog.showSaveDialog(win, { title: 'Save Crocky file', defaultPath: 'My Keepers.crocky', filters: SHARE_FILTERS });
    if (res.canceled || !res.filePath) return null;
    if (!vault.unlocked) throw new VaultError('LOCKED', 'Vault is locked');
    const file = /\.crocky$/i.test(res.filePath) ? res.filePath : res.filePath + '.crocky';
    fs.writeFileSync(file, createShareFile(data));
    return { name: path.basename(file) };
  });

  // Register screen: choose the file now, it is used when the account is created.
  handle('share:pick', async () => {
    const picked = await pickShareFile();
    if (!picked) return null;
    pendingImport = picked.data;
    return { name: picked.name, count: picked.data.keepers.length };
  });

  handle('share:clear', async () => {
    pendingImport = null;
    return true;
  });

  // Load Crocky: hand the decrypted Keepers to the open vault, which merges and saves them.
  handle('share:load', async () => {
    if (!vault.unlocked) throw new VaultError('LOCKED', 'Vault is locked');
    const picked = await pickShareFile();
    if (!picked) return null;
    if (!vault.unlocked) throw new VaultError('LOCKED', 'Vault is locked');
    return { name: picked.name, keepers: picked.data.keepers };
  });

  // A .crocky file opened from Windows: tell the interface its name, and load it once a vault is open.
  handle('share:incoming', async () => (incomingFile ? { name: path.basename(incomingFile) } : null));

  handle('share:loadIncoming', async () => {
    if (!incomingFile) return null;
    if (!vault.unlocked) throw new VaultError('LOCKED', 'Vault is locked');
    const file = incomingFile;
    incomingFile = null;
    const opened = readShareFileAt(file);
    return { name: opened.name, keepers: opened.data.keepers };
  });

  handle('clipboard:copy', async (text) => {
    if (typeof text !== 'string' || !vault.unlocked) return false;
    if (clipboardTimer) clearTimeout(clipboardTimer);
    clipboard.writeText(text);
    clipboardSecret = text;
    clipboardTimer = setTimeout(clearClipboardIfOurs, CLIPBOARD_CLEAR_MS);
    return true;
  });
}
