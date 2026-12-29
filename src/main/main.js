'use strict';
const { app, BrowserWindow, ipcMain, dialog, clipboard, session, Menu, Tray, screen, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const { Vault, VaultError, createShareFile, readShareFile, sanitize, makePin, checkPin } = require('./vault');

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const INDEX_FILE = path.join(RENDERER_DIR, 'index.html');
const ASSISTANT_FILE = path.join(RENDERER_DIR, 'assistant.html');
const CLIPBOARD_CLEAR_MS = 30000;
const MAX_SHARE_FILE = 64 * 1024 * 1024;
const SHARE_FILTERS = [{ name: 'CrockyPass share file', extensions: ['crocky'] }];
const HIDDEN_ARG = '--hidden'; // started by Windows at sign-in: stay in the tray

// Crockstar Assistant: a small always-on-top window with the croc face, and a panel that opens next to it.
const FACE = 84;
const PANEL = { width: 372, height: 500, gap: 8 };
const ASSISTANT_IDLE_MS = 90 * 1000;
const PIN_MAX_FAILS = 5;
const ASSISTANT_RESULTS = 80;

let win = null;
let vault = null;
let failedLogins = 0;
let clipboardTimer = null;
let clipboardSecret = null;
let incomingFile = null; // .crocky file opened from Windows (double-click), waiting to be loaded
let pendingImport = null; // share file chosen on the register screen, waiting for the account to be created
let quitting = false;
let tray = null;

let live = null; // settings of the account whose key is in memory (Instant PIN hash included)
let prefs = { assistant: false, pos: null }; // not secret: remembered between runs
let prefsFile = null;

const asst = { win: null, open: false, anchor: 'tl', data: null, fails: 0, blocked: false, idle: null, drag: null };

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    showMain();
    queueIncoming(findShareFileArg(argv));
  });
  app.whenReady().then(start);
}

function start() {
  vault = new Vault(path.join(app.getPath('userData'), 'vaults'));
  prefsFile = path.join(app.getPath('userData'), 'prefs.json');
  loadPrefs();
  Menu.setApplicationMenu(null);

  // The app never talks to the network: block every request that is not a local file.
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const ok = /^(file|data|blob|devtools|chrome-extension):/i.test(details.url);
    cb({ cancel: !ok });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  incomingFile = findShareFileArg(process.argv);
  registerIpc();
  createWindow(process.argv.includes(HIDDEN_ARG) && prefs.assistant && !incomingFile);
  syncAssistant();

  // When Windows locks or sleeps, Crockstar always asks for the PIN again; the vault follows its setting.
  for (const evt of ['lock-screen', 'suspend']) {
    powerMonitor.on(evt, () => {
      closeAssistantPanel();
      if (!live || live.lockOnSystemLock) lockMain(true);
    });
  }
}

function createWindow(hidden) {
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
  if (!hidden) win.once('ready-to-show', () => win && win.show());
  // With Crockstar on, closing the window keeps CrockyPass running in the tray.
  win.on('close', (e) => {
    if (quitting || !wantAssistant()) return;
    e.preventDefault();
    win.hide();
  });
  win.on('closed', () => {
    win = null;
  });
  win.loadFile(INDEX_FILE);
}

function showMain() {
  if (!win || win.isDestroyed()) return createWindow(false);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quitApp() {
  quitting = true;
  app.quit();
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

// ---------------------------------------------------------------- preferences (nothing secret)

function loadPrefs() {
  try {
    const p = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
    const pos = p && p.pos && Number.isFinite(p.pos.x) && Number.isFinite(p.pos.y) ? { x: Math.round(p.pos.x), y: Math.round(p.pos.y) } : null;
    prefs = { assistant: !!(p && p.assistant === true), pos };
  } catch {
    prefs = { assistant: false, pos: null };
  }
}

function savePrefs() {
  try {
    fs.writeFileSync(prefsFile, JSON.stringify(prefs));
  } catch {
    /* preferences are a convenience: never fail because of them */
  }
}

// ---------------------------------------------------------------- locking

/** True while the open account has Crockstar on: its key stays in memory so the PIN can open it. */
function assistantActive() {
  return !!(live && live.assistant && live.pin && vault.unlocked);
}

/** Should the croc face be on screen? Before the first sign-in, the last choice is remembered. */
function wantAssistant() {
  return live ? assistantActive() : prefs.assistant;
}

/** Remember the settings of the account that was just opened or saved. */
function adopt(data) {
  live = data.settings;
  if (prefs.assistant !== assistantActive()) {
    prefs.assistant = assistantActive();
    savePrefs();
  }
  if (asst.data) asst.data = data; // an open Crockstar panel sees the change at once
  syncAssistant();
  return forWindow(data);
}

/** What the main window receives: everything except the PIN hash. */
function forWindow(data) {
  const { pin, ...rest } = data.settings;
  return { ...data, settings: { ...rest, hasPin: !!pin } };
}

/** Forget the key completely: only the master password opens the vault again. */
function lockEverything(notify, reason) {
  pendingImport = null;
  closeAssistantPanel();
  if (vault) vault.lock();
  live = null;
  syncAssistant();
  if (notify && win && !win.isDestroyed()) win.webContents.send('vault:locked', reason || 'system');
}

/**
 * Lock the main window. With Crockstar on, the key stays in memory for the Instant PIN;
 * the window itself still needs the master password.
 */
function lockMain(notify) {
  pendingImport = null;
  if (assistantActive()) {
    if (notify && win && !win.isDestroyed()) win.webContents.send('vault:locked', 'system');
    return;
  }
  lockEverything(notify);
}

async function copySecret(text) {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = null;
  await clipboard.writeText(text);
  clipboardSecret = text;
  clipboardTimer = setTimeout(clearClipboardIfOurs, CLIPBOARD_CLEAR_MS);
}

// In current Electron the clipboard answers with a Promise; `await` also accepts the older plain string.
async function clearClipboardIfOurs() {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = null;
  const secret = clipboardSecret;
  clipboardSecret = null;
  if (secret === null) return;
  try {
    if ((await clipboard.readText()) === secret) await clipboard.clear();
  } catch {
    /* the clipboard is busy or gone: nothing more to do */
  }
}

app.on('window-all-closed', () => quitApp());
app.on('before-quit', (e) => {
  quitting = true;
  stopDrag();
  if (vault) vault.lock();
  live = null;
  asst.data = null;
  if (clipboardSecret !== null) {
    // Do not leave a copied password behind: clear it first, then quit for real.
    e.preventDefault();
    clearClipboardIfOurs().finally(() => app.quit());
  }
});

// ---------------------------------------------------------------- Crockstar Assistant

function syncAssistant() {
  const want = wantAssistant() && !quitting;
  if (want && !asst.win) createAssistant();
  if (!want && asst.win) {
    closeAssistantPanel();
    const w = asst.win;
    asst.win = null;
    w.destroy();
    // Crockstar is gone: a window hidden in the tray would be unreachable, so bring it back.
    if (!quitting && win && !win.isDestroyed() && !win.isVisible()) win.show();
  }
  if (want && !tray) createTray();
  if (!want && tray) {
    tray.destroy();
    tray = null;
  }
  sendAssistantState();
}

function createTray() {
  try {
    tray = new Tray(path.join(__dirname, 'tray.png'));
  } catch {
    tray = null;
    return;
  }
  tray.setToolTip('CrockyPass');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open CrockyPass', click: showMain },
      { label: 'Lock everything', click: () => lockEverything(true, 'tray') },
      { type: 'separator' },
      { label: 'Quit CrockyPass', click: quitApp },
    ])
  );
  tray.on('click', showMain);
}

function facePosition() {
  const area = screen.getPrimaryDisplay().workArea;
  let pos = prefs.pos || { x: area.x + area.width - FACE - 28, y: area.y + area.height - FACE - 120 };
  // Never restore the face somewhere no screen shows.
  const d = screen.getDisplayMatching({ x: pos.x, y: pos.y, width: FACE, height: FACE }).workArea;
  pos = {
    x: Math.min(Math.max(pos.x, d.x), d.x + d.width - FACE),
    y: Math.min(Math.max(pos.y, d.y), d.y + d.height - FACE),
  };
  return pos;
}

function createAssistant() {
  const pos = facePosition();
  const w = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: FACE,
    height: FACE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'Crockstar',
    webPreferences: {
      preload: path.join(__dirname, 'assistant-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  asst.win = w;
  asst.open = false;
  w.setAlwaysOnTop(true, 'screen-saver'); // above every other window, full-screen ones included
  if (app.isPackaged) w.setContentProtection(true);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('will-attach-webview', (e) => e.preventDefault());
  w.once('ready-to-show', () => !w.isDestroyed() && w.showInactive());
  w.on('close', (e) => {
    if (!quitting && asst.win === w) e.preventDefault(); // Alt+F4 must not remove the face
  });
  w.on('closed', () => {
    if (asst.win === w) asst.win = null;
  });
  w.loadFile(ASSISTANT_FILE);
}

function assistantMode() {
  if (!assistantActive()) return 'signin';
  if (asst.blocked) return 'blocked';
  return asst.data ? 'open' : 'pin';
}

function assistantState() {
  return { mode: assistantMode(), open: asst.open, anchor: asst.anchor, left: Math.max(0, PIN_MAX_FAILS - asst.fails) };
}

function sendAssistantState() {
  if (asst.win && !asst.win.isDestroyed()) asst.win.webContents.send('assistant:state', assistantState());
}

function touchAssistant() {
  if (asst.idle) clearTimeout(asst.idle);
  asst.idle = asst.open ? setTimeout(closeAssistantPanel, ASSISTANT_IDLE_MS) : null;
}

/** Where the face is on screen right now, whether the panel is open or not. */
function faceBounds() {
  const b = asst.win.getBounds();
  if (!asst.open) return { x: b.x, y: b.y };
  return {
    x: asst.anchor[1] === 'l' ? b.x : b.x + b.width - FACE,
    y: asst.anchor[0] === 't' ? b.y : b.y + b.height - FACE,
  };
}

function openAssistantPanel() {
  const w = asst.win;
  if (!w || w.isDestroyed() || asst.open) return;
  const face = faceBounds();
  const area = screen.getDisplayMatching({ x: face.x, y: face.y, width: FACE, height: FACE }).workArea;
  const height = FACE + PANEL.gap + PANEL.height;
  // Open towards the side with room, keeping the face exactly where it is.
  const down = face.y + height <= area.y + area.height || face.y + FACE - height < area.y;
  const right = face.x + PANEL.width <= area.x + area.width || face.x + FACE - PANEL.width < area.x;
  asst.anchor = (down ? 't' : 'b') + (right ? 'l' : 'r');
  asst.open = true;
  w.setBounds({
    x: right ? face.x : face.x + FACE - PANEL.width,
    y: down ? face.y : face.y + FACE - height,
    width: PANEL.width,
    height,
  });
  w.show();
  w.focus();
  touchAssistant();
  sendAssistantState();
}

/** Closing the panel always forgets the decrypted Keepers: the next opening asks for the PIN. */
function closeAssistantPanel() {
  asst.data = null;
  if (asst.idle) clearTimeout(asst.idle);
  asst.idle = null;
  const w = asst.win;
  if (!w || w.isDestroyed()) {
    asst.open = false;
    return;
  }
  if (asst.open) {
    const face = faceBounds();
    asst.open = false;
    w.setBounds({ x: face.x, y: face.y, width: FACE, height: FACE });
  }
  sendAssistantState();
}

function startDrag() {
  const w = asst.win;
  if (!w || w.isDestroyed() || asst.drag) return;
  const cursor = screen.getCursorScreenPoint();
  const b = w.getBounds();
  const offset = { x: cursor.x - b.x, y: cursor.y - b.y };
  const size = { width: b.width, height: b.height };
  asst.drag = setInterval(() => {
    if (!asst.win || asst.win.isDestroyed()) return stopDrag();
    const c = screen.getCursorScreenPoint();
    // setBounds (not setPosition): a transparent window must keep its exact size while it moves
    asst.win.setBounds({ x: c.x - offset.x, y: c.y - offset.y, ...size });
  }, 12);
}

function stopDrag() {
  if (!asst.drag) return;
  clearInterval(asst.drag);
  asst.drag = null;
  if (!asst.win || asst.win.isDestroyed()) return;
  prefs.pos = faceBounds();
  savePrefs();
}

function assistantRows() {
  if (!asst.data) throw new VaultError('LOCKED', 'Enter your PIN');
  return asst.data;
}

// ---------------------------------------------------------------- IPC

function sentBy(event, target, file) {
  const frame = event.senderFrame;
  if (!target || target.isDestroyed() || !frame || event.sender !== target.webContents) return false;
  try {
    const url = new URL(frame.url);
    return url.protocol === 'file:' && path.resolve(decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1')) === path.resolve(file);
  } catch {
    return false;
  }
}

function serve(channel, allowed, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!allowed(event)) return { ok: false, code: 'DENIED', error: 'Not allowed' };
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      if (e instanceof VaultError) return { ok: false, code: e.code, error: e.message };
      console.error(channel, e);
      return { ok: false, code: 'ERROR', error: 'Something went wrong. Please try again.' };
    }
  });
}

/** Channels of the main window. */
function handle(channel, fn) {
  serve(channel, (event) => sentBy(event, win, INDEX_FILE), fn);
}

/** Channels of the Crockstar window: it can search and copy, and nothing else. */
function handleAssistant(channel, fn) {
  serve(channel, (event) => sentBy(event, asst.win, ASSISTANT_FILE), fn);
}

function checkCredentials(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') throw new VaultError('INPUT', 'Missing username or password');
  const u = username.normalize('NFKC').trim();
  if (u.length < 3 || u.length > 64) throw new VaultError('INPUT', 'Username must be 3 to 64 characters');
  if (password.length < 8) throw new VaultError('INPUT', 'Password must be at least 8 characters');
  if (password.length > 1024) throw new VaultError('INPUT', 'Password is too long');
}

function fileNameFrom(name, fallback) {
  const clean = typeof name === 'string' ? name.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 80) : '';
  return (clean || fallback) + '.crocky';
}

function registerIpc() {
  handle('auth:register', async ({ username, password, useShareFile } = {}) => {
    checkCredentials(username, password);
    if (useShareFile && !pendingImport) throw new VaultError('BADFILE', 'Choose the .crocky file again');
    closeAssistantPanel();
    const data = await vault.register(username, password, useShareFile ? pendingImport : { keepers: [] });
    pendingImport = null;
    asst.fails = 0;
    asst.blocked = false;
    return adopt(data);
  });

  handle('auth:login', async ({ username, password } = {}) => {
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      throw new VaultError('AUTH', 'Wrong username or password');
    }
    if (failedLogins > 2) await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (failedLogins - 3))));
    try {
      const data = await vault.login(username, password);
      failedLogins = 0;
      // The master password clears a blocked PIN.
      asst.fails = 0;
      asst.blocked = false;
      closeAssistantPanel();
      return adopt(data);
    } catch (e) {
      failedLogins++;
      throw e;
    }
  });

  handle('auth:lock', async () => {
    lockMain(false);
    return true;
  });

  handle('vault:save', async (data) => {
    if (!vault.unlocked || !live) throw new VaultError('LOCKED', 'Vault is locked');
    // The window never holds the PIN hash: it is put back here, before the settings are checked.
    const settings = { ...(data && typeof data.settings === 'object' ? data.settings : null), pin: live.pin };
    const clean = sanitize({ ...data, settings });
    vault.save(clean);
    adopt(clean);
    return true;
  });

  // ---- Instant PIN: hashed here, stored inside the encrypted vault
  async function storePin(pin) {
    if (!vault.unlocked || !live) throw new VaultError('LOCKED', 'Vault is locked');
    const data = vault.read();
    data.settings.pin = pin;
    if (!pin) data.settings.assistant = false;
    vault.save(data);
    asst.fails = 0;
    asst.blocked = false;
    closeAssistantPanel();
    return adopt(data).settings;
  }

  handle('pin:set', async (pin) => storePin(await makePin(pin)));
  handle('pin:clear', async () => storePin(null));

  // ---- app
  handle('app:quit', async () => {
    setImmediate(quitApp);
    return true;
  });

  function autoStart() {
    if (!app.isPackaged) return { available: false, on: false };
    return { available: true, on: app.getLoginItemSettings({ args: [HIDDEN_ARG] }).openAtLogin };
  }

  handle('app:autoStart', async () => autoStart());
  handle('app:setAutoStart', async (on) => {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on === true, args: [HIDDEN_ARG] });
    return autoStart();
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

  // Share: write an encrypted one-time copy of Keepers and Eggers to a .crocky file.
  // `data` is the whole vault for a backup, or only the chosen Keepers / Eggers.
  handle('share:export', async ({ password, data, name } = {}) => {
    if (typeof password !== 'string' || !(await vault.verifyPassword(password))) {
      throw new VaultError('AUTH', 'Wrong password');
    }
    const res = await dialog.showSaveDialog(win, { title: 'Save Crocky file', defaultPath: fileNameFrom(name, 'My Keepers'), filters: SHARE_FILTERS });
    if (res.canceled || !res.filePath) return null;
    if (!vault.unlocked) throw new VaultError('LOCKED', 'Vault is locked');
    const file = /\.crocky$/i.test(res.filePath) ? res.filePath : res.filePath + '.crocky';
    fs.writeFileSync(file, createShareFile(data)); // settings and the PIN never leave the vault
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
    return { name: picked.name, keepers: picked.data.keepers, eggers: picked.data.eggers };
  });

  // A .crocky file opened from Windows: tell the interface its name, and load it once a vault is open.
  handle('share:incoming', async () => (incomingFile ? { name: path.basename(incomingFile) } : null));

  handle('share:loadIncoming', async () => {
    if (!incomingFile) return null;
    if (!vault.unlocked) throw new VaultError('LOCKED', 'Vault is locked');
    const file = incomingFile;
    incomingFile = null;
    const opened = readShareFileAt(file);
    return { name: opened.name, keepers: opened.data.keepers, eggers: opened.data.eggers };
  });

  handle('clipboard:copy', async (text) => {
    if (typeof text !== 'string' || !vault.unlocked) return false;
    await copySecret(text);
    return true;
  });

  // ---------------------------------------------------------- Crockstar window
  handleAssistant('assistant:state', async () => assistantState());

  // A click on the face: open the panel, close it, or bring up the sign-in window.
  handleAssistant('assistant:toggle', async () => {
    if (asst.open) closeAssistantPanel();
    else if (assistantMode() === 'signin') showMain();
    else openAssistantPanel();
    return assistantState();
  });

  handleAssistant('assistant:close', async () => {
    closeAssistantPanel();
    return assistantState();
  });

  handleAssistant('assistant:openMain', async () => {
    closeAssistantPanel();
    showMain();
    return true;
  });

  handleAssistant('assistant:drag', async (on) => {
    if (on === true) startDrag();
    else stopDrag();
    return true;
  });

  handleAssistant('assistant:unlock', async (pin) => {
    if (!assistantActive()) throw new VaultError('LOCKED', 'Sign in to CrockyPass first');
    if (asst.blocked) throw new VaultError('BLOCKED', 'Too many wrong PINs');
    touchAssistant();
    if (asst.fails > 1) await new Promise((r) => setTimeout(r, 400 * asst.fails));
    const record = live && live.pin;
    if (!(await checkPin(pin, record)) || !assistantActive() || live.pin !== record) {
      asst.fails++;
      if (asst.fails >= PIN_MAX_FAILS) {
        asst.blocked = true;
        sendAssistantState();
        throw new VaultError('BLOCKED', 'Too many wrong PINs');
      }
      throw new VaultError('PIN', 'Wrong PIN');
    }
    asst.fails = 0;
    asst.data = vault.read();
    sendAssistantState();
    return assistantState();
  });

  // Search: names and usernames only. Passwords are sent one at a time, when a Keeper is opened.
  handleAssistant('assistant:list', async ({ q, egger } = {}) => {
    const data = assistantRows();
    touchAssistant();
    const query = typeof q === 'string' ? q.normalize('NFKC').trim().toLowerCase().slice(0, 200) : '';
    const inEgger = typeof egger === 'string' && egger ? egger : '';
    const names = new Map(data.eggers.map((g) => [g.id, g.name]));
    const matches = data.keepers.filter((k) => {
      if (inEgger && k.egger !== inEgger) return false;
      if (!query) return true;
      return k.name.toLowerCase().includes(query) || k.username.toLowerCase().includes(query) || (names.get(k.egger) || '').toLowerCase().includes(query);
    });
    return {
      total: matches.length,
      keepers: matches.slice(0, ASSISTANT_RESULTS).map((k) => ({ id: k.id, name: k.name, username: k.username, logo: k.logo, egger: names.get(k.egger) || '' })),
      eggers: data.eggers.map((g) => ({ id: g.id, name: g.name, color: g.color, logo: g.logo, count: data.keepers.filter((k) => k.egger === g.id).length })),
    };
  });

  handleAssistant('assistant:reveal', async (id) => {
    const k = assistantRows().keepers.find((x) => x.id === id);
    touchAssistant();
    if (!k) throw new VaultError('INPUT', 'That Keeper is gone');
    return { username: k.username, password: k.password };
  });

  handleAssistant('assistant:copy', async ({ id, field } = {}) => {
    const k = assistantRows().keepers.find((x) => x.id === id);
    touchAssistant();
    const text = k ? (field === 'username' ? k.username : k.password) : '';
    if (!text) return false;
    await copySecret(text);
    return true;
  });
}
