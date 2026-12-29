'use strict';
/* CrockyPass interface. All secrets are encrypted in the main process;
   this file only ever holds the decrypted Keepers while the vault is open. */
(() => {
  const api = window.crocky;
  const $ = (id) => document.getElementById(id);
  const LOGO_SIZE = 192;
  const LOGO_MAX_CHARS = 380000;
  const HOLD_MS = 600;     // press and hold an Egger this long to break it
  const DRAG_START = 7;    // pixels the pointer must travel before a drag begins
  const UNDO_MAX = 20;
  const EGG_COLORS = [
    ['', 'Natural'],
    ['#8fe3b0', 'Mint'],
    ['#8ec9f7', 'Sky'],
    ['#c3aaf5', 'Lavender'],
    ['#f7a6c4', 'Pink'],
    ['#f9b48a', 'Peach'],
    ['#f4dc6a', 'Lemon'],
    ['#7fdcd3', 'Aqua'],
    ['#f08c8c', 'Coral'],
    ['#b9c2cc', 'Stone'],
  ];

  let vault = null;        // { v, keepers, eggers, settings } while unlocked
  let mode = 'login';      // 'login' | 'register'
  let editingId = null;    // id of the Keeper open in the panel (null = new)
  let draftLogo = '';
  let draftEgger = '';     // Egger a new Keeper is being created in
  let snapshot = '';
  let toastTimer = null;
  let idleTimer = null;
  let confirmAction = null;
  let openEggerId = null;  // Egger whose popup is open
  let returnEgger = null;  // Egger popup to come back to when another dialog closes
  let panelReturn = null;  // Egger popup to come back to when the Keeper panel closes
  let shareScope = null;   // what the share dialog is about to save
  let groupEdit = null;    // state of the New / Edit Egger dialog
  let breakId = null;
  let logoTarget = null;   // Egger waiting for the image being picked
  let pinThenAssistant = false;
  let undoStack = [];      // organising steps that Ctrl+Z can take back
  let drag = null;
  let suppressClick = false;

  // ------------------------------------------------------------ helpers
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function iconButton(name, label, onClick) {
    const b = el('button', 'icon-btn');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.appendChild(icon(name));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    return b;
  }

  function toast(message, isError, ms) {
    const t = $('toast');
    t.textContent = message;
    t.classList.toggle('is-error', !!isError);
    t.hidden = true;
    void t.offsetWidth; // restart the animation
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), ms || (isError ? 4200 : 2400));
  }

  function showError(node, message) {
    node.textContent = message;
    node.hidden = true;
    void node.offsetWidth;
    node.hidden = false;
  }

  function busy(button, on) {
    button.classList.toggle('is-busy', on);
    button.disabled = on;
  }

  async function copy(text, what) {
    if (!text) return toast('Nothing to copy');
    const res = await api.copy(text);
    if (res.ok && res.data) toast(what + ' copied. Clipboard clears in 30 seconds');
    else toast('Could not copy', true);
  }

  function newId() {
    return crypto.randomUUID();
  }

  function countLabel(n) {
    return n === 1 ? '1 Keeper' : n + ' Keepers';
  }

  function eggerCountLabel(n) {
    return n === 1 ? '1 Egger' : n + ' Eggers';
  }

  function keeperLabel(k) {
    return k.name || k.username || 'Untitled Keeper';
  }

  function eggerLabel(g) {
    return g.name || 'Untitled Egger';
  }

  function eggerOf(id) {
    return (id && vault && vault.eggers.find((g) => g.id === id)) || null;
  }

  function keeperOf(id) {
    return (id && vault && vault.keepers.find((k) => k.id === id)) || null;
  }

  function keepersIn(id) {
    return vault.keepers.filter((k) => k.egger === id);
  }

  /** "Egger 01", "Egger 02"... the first one that is free. */
  function nextEggerName() {
    const used = new Set(vault.eggers.map((g) => g.name.trim().toLowerCase()));
    for (let i = vault.eggers.length + 1; ; i++) {
      const name = 'Egger ' + String(i).padStart(2, '0');
      if (!used.has(name.toLowerCase())) return name;
    }
  }

  /** Draw an egg (whole or cracked) in the Egger's color. */
  function eggArt(node, color, broken) {
    node.className = 'egg-art' + (broken ? ' egg-art-broken' : '');
    const img = el('img');
    img.src = broken ? 'assets/egg-broken.webp' : 'assets/egg.webp';
    img.alt = '';
    img.draggable = false;
    node.replaceChildren(img);
    if (color) {
      const tint = el('span', 'egg-tint');
      tint.style.backgroundColor = color;
      node.appendChild(tint);
    }
    return node;
  }

  // ------------------------------------------------------------ auth
  const authForm = $('auth-form');
  const authUser = $('auth-username');
  const authPass = $('auth-password');
  const authConfirm = $('auth-confirm');
  let pickedFile = null; // { name, count }: .crocky file chosen on the register screen
  const authError = $('auth-error');
  const authSubmit = $('auth-submit');

  function setMode(next) {
    mode = next;
    const reg = mode === 'register';
    $('tab-login').classList.toggle('is-active', !reg);
    $('tab-register').classList.toggle('is-active', reg);
    $('tab-login').setAttribute('aria-selected', String(!reg));
    $('tab-register').setAttribute('aria-selected', String(reg));
    document.querySelector('.segmented').classList.toggle('is-register', reg);
    $('register-extra').hidden = !reg;
    $('confirm-field').hidden = !reg;
    $('pw-row').classList.toggle('is-two', reg);
    authUser.placeholder = reg ? 'Any name you like, no email needed' : 'Your username';
    $('auth-title').textContent = reg ? 'Create your vault' : 'Welcome back';
    $('auth-sub').textContent = reg
      ? 'Pick a username and a strong password.'
      : 'Enter your username and password to unlock your Keepers.';
    authPass.placeholder = reg ? 'Master password' : 'Your master password';
    authSubmit.querySelector('.btn-label').textContent = reg ? 'Create account' : 'Unlock';
    authError.hidden = true;
    updateStrength();
  }

  function strengthOf(pw) {
    if (!pw) return 0;
    if (pw.length < 8) return 1;
    const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
    let score = 1;
    if (pw.length >= 10 && classes >= 2) score = 2;
    if (pw.length >= 12 && classes >= 3) score = 3;
    if (pw.length >= 16 && classes >= 3) score = 4;
    if (pw.length >= 20 && classes >= 2) score = Math.max(score, 4);
    if (new Set(pw).size <= 3) score = 1;
    return score;
  }

  function updateStrength() {
    const pw = authPass.value;
    const score = strengthOf(pw);
    $('strength').dataset.score = String(score);
    const labels = ['At least 8 characters', pw.length < 8 ? 'Too short' : 'Weak', 'Fair', 'Good', 'Strong'];
    $('strength-label').textContent = labels[score];
  }

  function clearAuthForm() {
    authPass.value = '';
    authConfirm.value = '';
    authError.hidden = true;
    setPickedFile(null);
    for (const b of document.querySelectorAll('[data-toggle]')) setReveal(b, false);
    updateStrength();
  }

  async function submitAuth(e) {
    e.preventDefault();
    const username = authUser.value.trim();
    const password = authPass.value;
    authError.hidden = true;

    if (mode === 'register') {
      if (username.length < 3) return showError(authError, 'Choose a username with at least 3 characters.');
      if (password.length < 8) return showError(authError, 'Your password needs at least 8 characters.');
      if (password !== authConfirm.value) return showError(authError, 'The two passwords do not match.');
    } else if (!username || !password) {
      return showError(authError, 'Enter your username and password.');
    }

    busy(authSubmit, true);
    const useFile = mode === 'register' && !!pickedFile;
    const res = mode === 'register' ? await api.register(username, password, useFile) : await api.login(username, password);
    busy(authSubmit, false);

    if (!res.ok) {
      showError(authError, res.error || 'Something went wrong.');
      if (res.code === 'BADFILE') setPickedFile(null);
      else authPass.focus();
      return;
    }
    const imported = useFile ? res.data.keepers.length : -1;
    vault = res.data;
    clearAuthForm();
    authUser.value = '';
    enterApp();
    if (imported >= 0) toast(countLabel(imported) + ' loaded from the .crocky file');
    checkIncoming();
  }

  function setPickedFile(info) {
    pickedFile = info;
    $('file-pick').classList.toggle('is-loaded', !!info);
    $('file-pick').querySelector('use').setAttribute('href', info ? '#i-check' : '#i-import');
    $('file-title').textContent = info ? info.name : 'I have a .crocky file';
    $('file-sub').textContent = info ? countLabel(info.count) + ' will be copied into your new account' : "Start with a copy of someone's Keepers";
    $('file-clear').hidden = !info;
  }

  function setReveal(button, show) {
    const input = $(button.dataset.toggle);
    input.type = show ? 'text' : 'password';
    if (input === authPass) authConfirm.type = input.type;
    button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    button.querySelector('use').setAttribute('href', show ? '#i-eye-off' : '#i-eye');
  }

  // ------------------------------------------------------------ views
  function enterApp() {
    $('view-auth').hidden = true;
    $('view-app').hidden = false;
    undoStack = [];
    render();
    resetIdle();
  }

  function lockUi(message) {
    vault = null;
    editingId = null;
    draftLogo = '';
    draftEgger = '';
    snapshot = '';
    undoStack = [];
    panelReturn = null;
    pinThenAssistant = false;
    logoTarget = null;
    clearTimeout(idleTimer);
    clearTimeout(toastTimer);
    $('toast').hidden = true;
    cancelDrag();
    closeCtx();
    closeFabMenu();
    closePanel(true);
    closeModal(true);
    $('grid').replaceChildren();
    $('shelf').replaceChildren();
    $('egger-list').replaceChildren();
    $('group-pick').replaceChildren();
    for (const id of ['k-name', 'k-username', 'k-password', 'k-notes', 'share-password', 'pin-input', 'group-name']) $(id).value = '';
    $('view-app').hidden = true;
    $('view-auth').hidden = false;
    setMode('login');
    clearAuthForm();
    authUser.focus();
    if (message) toast(message);
  }

  async function lock(message) {
    await api.lock();
    lockUi(message);
  }

  /** Auto-lock follows the settings: on or off, and 1 to 40 minutes. */
  function resetIdle() {
    clearTimeout(idleTimer);
    if (!vault || !vault.settings.autoLock) return;
    const minutes = vault.settings.lockMinutes;
    idleTimer = setTimeout(() => lock('Locked after ' + minutes + (minutes === 1 ? ' minute' : ' minutes') + ' of inactivity'), minutes * 60 * 1000);
  }

  // ------------------------------------------------------------ saving and undo
  function snap() {
    return { keepers: vault.keepers, eggers: vault.eggers, settings: vault.settings };
  }

  /** Save the vault; when that fails, put everything back the way it was. */
  async function persist(previous) {
    const res = await api.save(vault);
    if (res.ok) return true;
    if (!vault) return false;
    Object.assign(vault, previous);
    render(true);
    if (!$('settings-modal').hidden) fillSettings();
    if (res.code === 'LOCKED') lockUi('Your vault was locked');
    else toast('Could not save. Your change was not stored', true);
    return false;
  }

  /** A change to how Keepers and Eggers are arranged. Ctrl+Z takes it back. */
  async function organize(label, change) {
    if (!vault) return false;
    const before = snap();
    change();
    render(true);
    if (!(await persist(before))) return false;
    undoStack.push({ label, keepers: before.keepers, eggers: before.eggers });
    if (undoStack.length > UNDO_MAX) undoStack.shift();
    return true;
  }

  async function undo() {
    if (!vault) return;
    const last = undoStack.pop();
    if (!last) return toast('Nothing to undo');
    const now = snap();
    vault.keepers = last.keepers;
    vault.eggers = last.eggers;
    render(true);
    if (await persist(now)) toast('Undone: ' + last.label);
  }

  // ------------------------------------------------------------ board: Eggers and Keepers
  function render(quiet) {
    if (!vault) return;
    const keepers = vault.keepers;
    const eggers = vault.eggers;
    const loose = keepers.filter((k) => !k.egger);
    const n = keepers.length;
    const g = eggers.length;
    $('keeper-count').textContent = countLabel(n) + (g ? ' · ' + eggerCountLabel(g) : '') + ' · encrypted on this device';
    const nothing = n === 0 && g === 0;
    $('empty').hidden = !nothing;
    $('board').hidden = nothing;
    $('fab').hidden = nothing;
    if (nothing) closeFabMenu();
    $('board').classList.toggle('is-quiet', !!quiet);
    $('sec-eggers').hidden = g === 0;
    // With every Keeper inside an Egger there is nothing loose to show.
    $('sec-keepers').hidden = g > 0 && loose.length === 0;
    $('egger-count').textContent = String(g);
    $('loose-count').textContent = String(loose.length);

    $('shelf').replaceChildren(...eggers.map((x, i) => eggNode(x, i)));

    const nodes = loose.map((k, i) => card(k, i));
    const add = el('button', 'card card-add');
    add.type = 'button';
    add.dataset.add = '';
    add.style.animationDelay = Math.min(loose.length, 12) * 35 + 'ms';
    const plus = el('span', 'plus');
    plus.appendChild(icon('plus'));
    add.append(plus, el('span', '', 'New Keeper'));
    nodes.push(add);
    $('grid').replaceChildren(...nodes);

    if (!$('egger-modal').hidden) fillEgger();
  }

  function logoNode(k, cls) {
    const box = el('span', cls);
    if (k.logo) {
      const img = el('img');
      img.src = k.logo;
      img.alt = '';
      img.draggable = false;
      box.classList.add('has-img');
      box.appendChild(img);
    } else {
      const letter = (k.name || k.username || '').trim().charAt(0).toUpperCase();
      if (letter) box.textContent = letter;
      else box.appendChild(icon('key'));
    }
    return box;
  }

  function onActivate(node, fn) {
    node.addEventListener('click', fn);
    node.addEventListener('keydown', (e) => {
      if (e.target === node && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        fn();
      }
    });
  }

  function card(k, i) {
    const c = el('article', 'card');
    c.tabIndex = 0;
    c.dataset.keeper = k.id;
    c.setAttribute('role', 'button');
    c.setAttribute('aria-label', 'Open Keeper ' + (k.name || k.username || 'without a name'));
    c.style.animationDelay = Math.min(i, 12) * 35 + 'ms';

    const text = el('div', 'card-text');
    text.append(el('div', 'card-name', k.name || 'Untitled Keeper'), el('div', 'card-user', k.username || 'No username'));

    const foot = el('div', 'card-foot');
    foot.appendChild(el('span', 'card-dots', k.password ? '••••••••' : ''));
    foot.append(
      iconButton('user', 'Copy username', () => copy(k.username, 'Username')),
      iconButton('copy', 'Copy password', () => copy(k.password, 'Password'))
    );

    c.append(logoNode(k, 'card-logo'), text, foot);
    onActivate(c, () => openPanel(k.id));
    return c;
  }

  function eggNode(g, i) {
    const count = keepersIn(g.id).length;
    const e = el('div', 'egg');
    e.tabIndex = 0;
    e.dataset.egger = g.id;
    e.setAttribute('role', 'button');
    e.setAttribute('aria-label', 'Open Egger ' + eggerLabel(g) + ', ' + countLabel(count));
    e.title = 'Click to open · hold to break · right-click for more';
    e.style.animationDelay = Math.min(i, 14) * 30 + 'ms';

    const wrap = el('span', 'egg-wrap');
    wrap.appendChild(eggArt(el('span'), g.color, openEggerId === g.id));
    wrap.appendChild(el('span', 'egg-count', String(count)));
    if (g.logo) {
      const badge = el('span', 'egg-logo');
      const img = el('img');
      img.src = g.logo;
      img.alt = '';
      img.draggable = false;
      badge.appendChild(img);
      wrap.appendChild(badge);
    }
    e.append(wrap, el('span', 'egg-name', eggerLabel(g)));
    onActivate(e, () => openEgger(g.id));
    return e;
  }

  // ------------------------------------------------------------ an opened Egger
  function openEgger(id) {
    if (!eggerOf(id)) return;
    closeCtx();
    openEggerId = id;
    returnEgger = null;
    fillEgger();
    openModal('egger-modal');
    render(true); // the egg on the shelf cracks open
  }

  function fillEgger() {
    const g = eggerOf(openEggerId);
    if (!g) return closeModal(true);
    const inside = keepersIn(g.id);
    eggArt($('egger-art'), g.color, true);
    $('egger-name').textContent = eggerLabel(g);
    $('egger-sub').textContent = countLabel(inside.length);
    const img = $('egger-logo-img');
    if (g.logo) img.src = g.logo;
    else img.removeAttribute('src');
    img.hidden = !g.logo;
    $('egger-logo-empty').style.display = g.logo ? 'none' : '';
    $('egger-logo').classList.toggle('has-img', !!g.logo);
    $('egger-logo').title = g.logo ? 'Change the image' : 'Add an image';
    $('egger-logo-remove').hidden = !g.logo;
    $('egger-empty').hidden = inside.length > 0;
    $('egger-list').hidden = inside.length === 0;
    $('egger-list').replaceChildren(...inside.map(eggerRow));
  }

  function eggerRow(k) {
    const row = el('div', 'erow');
    row.tabIndex = 0;
    row.dataset.keeper = k.id;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', 'Open Keeper ' + keeperLabel(k));
    const text = el('span', 'erow-text');
    text.append(el('strong', '', k.name || 'Untitled Keeper'), el('small', '', k.username || 'No username'));
    row.append(
      logoNode(k, 'erow-logo'),
      text,
      iconButton('user', 'Copy username', () => copy(k.username, 'Username')),
      iconButton('copy', 'Copy password', () => copy(k.password, 'Password')),
      iconButton('out', 'Take out of this Egger', () => takeOut(k.id))
    );
    onActivate(row, () => openFromEgger(k.id));
    return row;
  }

  /** Open a Keeper (or a new one) from the Egger popup, and come back to the popup afterwards. */
  function openFromEgger(keeperId) {
    const back = openEggerId;
    closeModal(true);
    openPanel(keeperId, back);
    panelReturn = back;
  }

  async function takeOut(keeperId) {
    const k = keeperOf(keeperId);
    const g = k && eggerOf(k.egger);
    if (!g) return;
    const ok = await organize('Keeper taken out of ' + eggerLabel(g), () => {
      vault.keepers = vault.keepers.map((x) => (x.id === keeperId ? { ...x, egger: '' } : x));
    });
    if (ok) toast('"' + keeperLabel(k) + '" is back in My Keepers');
  }

  async function updateEgger(id, values) {
    if (!eggerOf(id)) return false;
    const before = snap();
    vault.eggers = vault.eggers.map((g) => (g.id === id ? { ...g, ...values, updatedAt: Date.now() } : g));
    render(true);
    return persist(before);
  }

  function pickEggerLogo(id) {
    if (!eggerOf(id)) return;
    logoTarget = id;
    $('egger-logo-file').click();
  }

  // ------------------------------------------------------------ New Egger / rename and color
  function openGroup(opts) {
    if (!vault) return;
    const g = eggerOf(opts && opts.id);
    closeCtx();
    closeFabMenu();
    groupEdit = { id: g ? g.id : null, color: g ? g.color : '' };
    $('group-title').textContent = g ? (opts.fresh ? 'Name your new Egger' : 'Edit Egger') : 'New Egger';
    $('group-name').value = g ? g.name : '';
    $('group-save').textContent = g ? 'Save' : 'Create Egger';

    const swatches = EGG_COLORS.map(([color, name]) => {
      const b = el('button', 'swatch' + (color ? '' : ' swatch-natural'));
      b.type = 'button';
      b.title = name;
      b.dataset.color = color;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', name);
      if (color) b.style.backgroundColor = color;
      b.addEventListener('click', () => setGroupColor(color));
      return b;
    });
    $('group-colors').replaceChildren(...swatches);
    setGroupColor(groupEdit.color);

    // Creating: choose which loose Keepers go inside straight away.
    const loose = g ? [] : vault.keepers.filter((k) => !k.egger);
    $('group-pick-field').hidden = !!g;
    $('group-pick-empty').hidden = loose.length > 0;
    $('group-pick').hidden = loose.length === 0;
    $('group-pick').replaceChildren(
      ...loose.map((k) => {
        const row = el('label', 'pick');
        const box = el('input');
        box.type = 'checkbox';
        box.value = k.id;
        const text = el('span', 'pick-text');
        text.append(el('strong', '', k.name || 'Untitled Keeper'), el('small', '', k.username || 'No username'));
        row.append(box, logoNode(k, 'erow-logo'), text);
        return row;
      })
    );
    openModal('group-modal');
    $('group-name').focus();
    $('group-name').select();
  }

  function setGroupColor(color) {
    if (!groupEdit) return;
    groupEdit.color = color;
    for (const b of $('group-colors').children) {
      const on = b.dataset.color === color;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    }
    eggArt($('group-art'), color, false);
  }

  async function saveGroup(e) {
    e.preventDefault();
    if (!vault || !groupEdit) return;
    const { id, color } = groupEdit;
    const name = $('group-name').value.trim();
    if (id) {
      const g = eggerOf(id);
      closeModal();
      if (g) await updateEgger(id, { name: name || g.name || nextEggerName(), color });
      return;
    }
    const picked = new Set(Array.from($('group-pick').querySelectorAll('input:checked'), (b) => b.value));
    const now = Date.now();
    const egger = { id: newId(), name: name || nextEggerName(), color, logo: '', createdAt: now, updatedAt: now };
    closeModal();
    const ok = await organize('Egger "' + egger.name + '" created', () => {
      vault.eggers = vault.eggers.concat([egger]);
      vault.keepers = vault.keepers.map((k) => (picked.has(k.id) ? { ...k, egger: egger.id } : k));
    });
    if (ok) toast(picked.size ? 'Egger created with ' + countLabel(picked.size) : 'Egger created. Drag Keepers onto it');
  }

  // ------------------------------------------------------------ break an Egger
  function askBreak(id, fromPopup) {
    const g = eggerOf(id);
    if (!g) return;
    closeCtx();
    breakId = id;
    returnEgger = fromPopup ? id : null;
    const n = keepersIn(id).length;
    $('break-text').textContent =
      '"' + eggerLabel(g) + '" goes away and ' + (n === 0 ? 'nothing else changes.' : (n === 1 ? 'its Keeper goes' : 'its ' + n + ' Keepers go') + ' back to My Keepers. Nothing is deleted.');
    openModal('break-modal');
    $('break-no').focus();
  }

  async function breakEgger() {
    const g = eggerOf(breakId);
    closeModal(true);
    if (!g) return;
    const ok = await organize('Egger "' + eggerLabel(g) + '" broken', () => {
      vault.keepers = vault.keepers.map((k) => (k.egger === g.id ? { ...k, egger: '' } : k));
      vault.eggers = vault.eggers.filter((x) => x.id !== g.id);
    });
    if (ok) toast('Egger broken. Press Ctrl+Z to put it back together', false, 5200);
  }

  // ------------------------------------------------------------ keeper panel
  const panel = $('panel');
  const kName = $('k-name');
  const kUser = $('k-username');
  const kPass = $('k-password');
  const kNotes = $('k-notes');

  function formState() {
    return JSON.stringify([kName.value, kUser.value, kPass.value, kNotes.value, draftLogo]);
  }

  function setLogo(dataUrl) {
    draftLogo = dataUrl || '';
    const img = $('logo-img');
    if (draftLogo) img.src = draftLogo;
    else img.removeAttribute('src');
    img.hidden = !draftLogo;
    $('logo-empty').hidden = !!draftLogo;
    $('logo-pick').classList.toggle('has-img', !!draftLogo);
    $('logo-remove').hidden = !draftLogo;
    $('logo-load').lastChild.textContent = draftLogo ? 'Change logo' : 'Load logo';
  }

  function openPanel(id, eggerId) {
    if (!vault) return;
    closeCtx();
    closeFabMenu();
    const k = id ? vault.keepers.find((x) => x.id === id) : null;
    const g = eggerOf(k ? k.egger : eggerId);
    editingId = k ? k.id : null;
    draftEgger = !k && g ? g.id : '';
    panelReturn = null;
    $('panel-title').textContent = (k ? 'Keeper' : 'New Keeper') + (g ? ' · ' + eggerLabel(g) : '');
    kName.value = k ? k.name : '';
    kUser.value = k ? k.username : '';
    kPass.value = k ? k.password : '';
    kNotes.value = k ? k.notes : '';
    setLogo(k ? k.logo : '');
    setReveal(document.querySelector('[data-toggle="k-password"]'), false);
    $('k-delete').hidden = !k;
    $('discard-bar').hidden = true;
    snapshot = formState();
    $('panel-backdrop').hidden = false;
    panel.hidden = false;
    (k ? kUser : kName).focus();
  }

  function closePanel(force) {
    if (panel.hidden) return;
    if (!force && formState() !== snapshot) {
      $('discard-bar').hidden = false;
      $('discard-no').focus();
      return;
    }
    panel.hidden = true;
    $('panel-backdrop').hidden = true;
    $('discard-bar').hidden = true;
    kPass.value = '';
    editingId = null;
    draftEgger = '';
    const back = panelReturn;
    panelReturn = null;
    if (back && vault && eggerOf(back)) openEgger(back);
  }

  async function saveKeeper(e) {
    e.preventDefault();
    if (!vault) return;
    const now = Date.now();
    const before = snap();
    const values = {
      name: kName.value.trim(),
      logo: draftLogo,
      username: kUser.value.trim(),
      password: kPass.value,
      notes: kNotes.value,
      updatedAt: now,
    };
    if (!values.name && !values.username && !values.password && !values.notes && !values.logo) {
      kName.focus();
      return toast('Add at least a name, username or password');
    }
    const isNew = !editingId;
    if (isNew) vault.keepers = before.keepers.concat([{ id: newId(), createdAt: now, egger: eggerOf(draftEgger) ? draftEgger : '', ...values }]);
    else vault.keepers = before.keepers.map((k) => (k.id === editingId ? { ...k, ...values } : k));

    busy($('k-save'), true);
    const ok = await persist(before);
    busy($('k-save'), false);
    if (!ok) return;
    undoStack = []; // older arrangements no longer match the Keepers
    render();
    closePanel(true);
    toast(isNew ? 'Keeper added' : 'Keeper saved');
  }

  function askDelete(id) {
    const k = keeperOf(id || editingId);
    if (!k) return;
    closeCtx();
    returnEgger = !panel.hidden ? null : openEggerId;
    $('confirm-text').textContent = '"' + keeperLabel(k) + '" will be removed for good. This cannot be undone.';
    confirmAction = async () => {
      const before = snap();
      vault.keepers = before.keepers.filter((x) => x.id !== k.id);
      closeModal();
      if (!(await persist(before))) return;
      undoStack = [];
      render();
      if (editingId === k.id) closePanel(true);
      toast('Keeper deleted');
    };
    openModal('confirm-modal');
    $('confirm-no').focus();
  }

  // ---- logo: any image is redrawn onto a canvas, so only clean pixels are stored
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('unreadable image'));
      };
      img.src = url;
    });
  }

  /** Turn a chosen image file into a small, clean data URL. Returns '' (after a message) when it cannot. */
  async function readLogo(file) {
    if (!file) return '';
    if (!/^image\//.test(file.type) || file.size > 25 * 1024 * 1024) {
      toast('Please choose an image file', true);
      return '';
    }
    try {
      const img = await loadImage(file);
      const w = img.naturalWidth || LOGO_SIZE;
      const h = img.naturalHeight || LOGO_SIZE;
      const scale = Math.min(1, LOGO_SIZE / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let data = canvas.toDataURL('image/webp', 0.920);
      if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/png');
      if (data.length > LOGO_MAX_CHARS) data = canvas.toDataURL('image/jpeg', 0.850);
      if (data.length > LOGO_MAX_CHARS) {
        toast('That image is too large', true);
        return '';
      }
      return data;
    } catch {
      toast('That image could not be read', true);
      return '';
    }
  }

  async function useLogoFile(file) {
    const data = await readLogo(file);
    if (data) setLogo(data);
  }

  // ------------------------------------------------------------ modals
  function openModal(id) {
    for (const m of document.querySelectorAll('.modal')) m.hidden = m.id !== id;
    $('modal-backdrop').hidden = false;
    $('modal-backdrop').classList.toggle('is-glass', id === 'egger-modal');
    $('modal-backdrop').classList.toggle('is-break', id === 'break-modal');
  }

  /** Close the dialog. Unless `stay` is set, a dialog opened from an Egger goes back to that Egger. */
  function closeModal(stay) {
    $('modal-backdrop').hidden = true;
    for (const m of document.querySelectorAll('.modal')) m.hidden = true;
    $('share-password').value = '';
    $('pin-input').value = '';
    confirmAction = null;
    shareScope = null;
    groupEdit = null;
    breakId = null;
    pinThenAssistant = false;
    const back = stay === true ? null : returnEgger;
    const wasOpen = openEggerId;
    returnEgger = null;
    openEggerId = null;
    if (back && vault && eggerOf(back)) return openEgger(back);
    if (wasOpen && vault) render(true); // the egg on the shelf closes again
  }

  // ---- Share: a backup of everything, or a Crocky of one Egger or one Keeper
  function shareData(scope) {
    if (scope.kind === 'egger') {
      const g = eggerOf(scope.id);
      return g ? { keepers: keepersIn(g.id), eggers: [g] } : null;
    }
    if (scope.kind === 'keeper') {
      const k = keeperOf(scope.id);
      return k ? { keepers: [{ ...k, egger: '' }], eggers: [] } : null;
    }
    return { keepers: vault.keepers, eggers: vault.eggers };
  }

  function openShare(scope) {
    if (!vault) return;
    closeCtx();
    scope = scope && scope.kind ? scope : { kind: 'all' };
    const data = shareData(scope);
    if (!data) return;
    if (!data.keepers.length) return toast(scope.kind === 'egger' ? 'This egg is empty: add a Keeper first' : 'Add a Keeper first, then you can create a backup');
    let what = 'all your Keepers and Eggers';
    let name = 'CrockyPass Backup';
    if (scope.kind === 'egger') {
      name = eggerLabel(data.eggers[0]);
      what = 'the Egger "' + name + '" and its ' + countLabel(data.keepers.length);
    } else if (scope.kind === 'keeper') {
      name = keeperLabel(data.keepers[0]);
      what = 'the Keeper "' + name + '"';
    }
    returnEgger = scope.kind === 'egger' && openEggerId === scope.id ? scope.id : null;
    shareScope = { ...scope, name };
    $('share-title').textContent = scope.kind === 'all' ? 'Create a backup' : 'Create a Crocky file';
    $('share-what').textContent = what;
    $('share-step-1').hidden = false;
    $('share-step-2').hidden = true;
    $('share-error').hidden = true;
    $('share-password').value = '';
    const back = returnEgger;
    openModal('share-modal');
    returnEgger = back;
    $('share-password').focus();
  }

  async function exportShare(e) {
    e.preventDefault();
    if (!vault || !shareScope) return;
    const btn = $('share-create');
    const pw = $('share-password').value;
    if (!pw) return showError($('share-error'), 'Enter your password to continue.');
    const data = shareData(shareScope);
    if (!data) return closeModal();
    $('share-error').hidden = true;
    busy(btn, true);
    const res = await api.exportShareFile(pw, data, shareScope.name);
    busy(btn, false);
    if (!res.ok) {
      $('share-password').value = '';
      if (res.code === 'LOCKED') return lockUi('Your vault was locked');
      showError($('share-error'), res.code === 'AUTH' ? 'That password is not correct.' : res.error);
      return $('share-password').focus();
    }
    if (!res.data) return; // save dialog cancelled: stay here so they can try again
    $('share-password').value = '';
    $('share-file-name').textContent = res.data.name;
    $('share-step-1').hidden = true;
    $('share-step-2').hidden = false;
    $('share-done').focus();
  }

  // ---- Load Crocky: bring the Keepers (and Eggers) of a .crocky file into the open vault
  function sameKeeper(a, b) {
    return a.name === b.name && a.username === b.username && a.password === b.password && a.notes === b.notes && a.logo === b.logo;
  }

  async function mergeKeepers(name, incoming, incomingEggers) {
    if (!vault) return;
    const before = snap();
    // An Egger that is already here (same id, or same name) is reused instead of duplicated.
    const eggerIds = new Set(before.eggers.map((g) => g.id));
    const eggerMap = new Map();
    const newEggers = [];
    for (const g of incomingEggers || []) {
      const label = g.name.trim().toLowerCase();
      const here = before.eggers.find((x) => x.id === g.id) || (label ? before.eggers.find((x) => x.name.trim().toLowerCase() === label) : null);
      if (here) {
        eggerMap.set(g.id, here.id);
        continue;
      }
      const id = eggerIds.has(g.id) ? newId() : g.id;
      eggerIds.add(id);
      eggerMap.set(g.id, id);
      newEggers.push({ ...g, id });
    }

    const ids = new Set(before.keepers.map((k) => k.id));
    const added = [];
    for (const k of incoming) {
      // identical Keepers are skipped, so loading the same file twice never duplicates
      if (before.keepers.some((p) => sameKeeper(p, k)) || added.some((p) => sameKeeper(p, k))) continue;
      const id = ids.has(k.id) ? newId() : k.id;
      ids.add(id);
      added.push({ ...k, id, egger: eggerMap.get(k.egger) || '' });
    }
    if (!added.length) return toast(incoming.length ? 'Nothing new: those Keepers are already here' : 'That file has no Keepers');
    const usedEggers = newEggers.filter((g) => added.some((k) => k.egger === g.id));
    vault.keepers = before.keepers.concat(added);
    vault.eggers = before.eggers.concat(usedEggers);
    if (!(await persist(before))) return;
    undoStack = [];
    render();
    const skipped = incoming.length - added.length;
    toast(countLabel(added.length) + (usedEggers.length ? ' and ' + eggerCountLabel(usedEggers.length) : '') + ' loaded from ' + name + (skipped ? ' (' + skipped + ' already here)' : ''));
  }

  async function loadCrocky() {
    if (!vault) return;
    const res = await api.loadShareFile();
    if (!res.ok) {
      if (res.code === 'LOCKED') return lockUi('Your vault was locked');
      return toast(res.error || 'That file could not be loaded', true);
    }
    if (res.data) await mergeKeepers(res.data.name, res.data.keepers, res.data.eggers); // null = dialog cancelled
  }

  // A .crocky file opened from Windows (double-click): load it now, or right after signing in.
  async function checkIncoming() {
    if (!vault) {
      const waiting = await api.peekIncomingFile();
      if (waiting.ok && waiting.data) toast('Sign in or create an account to load ' + waiting.data.name, false, 7000);
      return;
    }
    const res = await api.loadIncomingFile();
    if (!res.ok) {
      if (res.code === 'LOCKED') return lockUi('Your vault was locked');
      return toast(res.error || 'That file could not be loaded', true);
    }
    if (res.data) await mergeKeepers(res.data.name, res.data.keepers, res.data.eggers);
  }

  // ------------------------------------------------------------ settings
  function fillSettings() {
    if (!vault) return;
    const s = vault.settings;
    $('set-autolock').checked = s.autoLock;
    $('set-minutes').value = String(s.lockMinutes);
    $('set-minutes').disabled = !s.autoLock;
    $('set-minutes-row').classList.toggle('is-off', !s.autoLock);
    showMinutes(s.lockMinutes);
    $('set-syslock').checked = s.lockOnSystemLock;
    $('set-assistant').checked = s.assistant;
    $('pin-status').textContent = s.hasPin ? 'Set. Type 4 new digits to change it' : 'Not set yet. Choose 4 digits';
    $('pin-save').textContent = s.hasPin ? 'Change PIN' : 'Set PIN';
    $('pin-clear').hidden = !s.hasPin;
  }

  function showMinutes(m) {
    const on = $('set-autolock').checked;
    $('set-minutes-out').textContent = m + ' min';
    $('set-lock-hint').textContent = on ? 'Locks after ' + m + (m === 1 ? ' minute' : ' minutes') + ' without activity' : 'CrockyPass stays open until you lock it';
  }

  async function openSettings() {
    if (!vault) return;
    closeCtx();
    closeFabMenu();
    fillSettings();
    $('set-autostart').checked = false;
    $('set-autostart').disabled = true;
    openModal('settings-modal');
    const res = await api.autoStart();
    if (!res.ok || $('settings-modal').hidden) return;
    $('set-autostart').disabled = !res.data.available;
    $('set-autostart').checked = res.data.on;
    $('set-autostart-hint').textContent = res.data.available ? 'CrockyPass waits in the tray, ready for your sign-in' : 'Available in the installed app';
  }

  async function saveSettings(patch) {
    if (!vault) return false;
    const before = snap();
    vault.settings = { ...vault.settings, ...patch };
    fillSettings();
    resetIdle();
    return persist(before);
  }

  async function toggleAssistant() {
    const on = $('set-assistant').checked;
    if (on && !vault.settings.hasPin) {
      // Crockstar opens with the Instant PIN, so that comes first.
      $('set-assistant').checked = false;
      pinThenAssistant = true;
      $('pin-input').focus();
      return toast('Choose your 4-digit Instant PIN first');
    }
    if (await saveSettings({ assistant: on })) toast(on ? 'Crockstar is on your screen. Click the croc and type your PIN' : 'Crockstar is off');
  }

  async function savePin(e) {
    e.preventDefault();
    if (!vault) return;
    const pin = $('pin-input').value;
    if (!/^\d{4}$/.test(pin)) {
      $('pin-input').focus();
      return toast('The PIN is 4 digits', true);
    }
    const turnOn = pinThenAssistant;
    busy($('pin-save'), true);
    const res = await api.setPin(pin);
    busy($('pin-save'), false);
    $('pin-input').value = '';
    if (!vault) return;
    if (!res.ok) {
      if (res.code === 'LOCKED') return lockUi('Your vault was locked');
      return toast(res.error || 'The PIN could not be saved', true);
    }
    vault.settings = res.data;
    pinThenAssistant = false;
    fillSettings();
    if (turnOn && !vault.settings.assistant) {
      if (await saveSettings({ assistant: true })) toast('PIN saved. Crockstar is on your screen');
    } else {
      toast('Instant PIN saved');
    }
  }

  async function clearPin() {
    if (!vault) return;
    const res = await api.clearPin();
    if (!vault) return;
    if (!res.ok) {
      if (res.code === 'LOCKED') return lockUi('Your vault was locked');
      return toast(res.error || 'The PIN could not be removed', true);
    }
    vault.settings = res.data;
    fillSettings();
    toast('Instant PIN removed. Crockstar is off');
  }

  // ------------------------------------------------------------ the + button
  function closeFabMenu() {
    $('fab-menu').hidden = true;
    $('fab').classList.remove('is-open');
    $('fab').setAttribute('aria-expanded', 'false');
  }

  function toggleFabMenu() {
    const open = $('fab-menu').hidden;
    closeCtx();
    $('fab-menu').hidden = !open;
    $('fab').classList.toggle('is-open', open);
    $('fab').setAttribute('aria-expanded', String(open));
    if (open) $('fab-keeper').focus();
  }

  // ------------------------------------------------------------ right-click menu
  function closeCtx() {
    $('ctx').hidden = true;
    $('ctx').replaceChildren();
  }

  function openCtx(x, y, items) {
    const menu = $('ctx');
    const nodes = [];
    for (const item of items) {
      if (!item) continue;
      if (item === 'sep') {
        nodes.push(el('div', 'ctx-sep'));
      } else if (item.swatches) {
        const row = el('div', 'ctx-swatches');
        for (const [color, name] of EGG_COLORS) {
          const b = el('button', 'swatch swatch-sm' + (color ? '' : ' swatch-natural') + (item.current === color ? ' is-on' : ''));
          b.type = 'button';
          b.title = name;
          b.setAttribute('aria-label', name + ' color');
          if (color) b.style.backgroundColor = color;
          b.addEventListener('click', () => {
            closeCtx();
            item.swatches(color);
          });
          row.appendChild(b);
        }
        nodes.push(row);
      } else {
        const b = el('button', 'ctx-item' + (item.danger ? ' is-danger' : '') + (item.purple ? ' is-purple' : ''));
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.append(icon(item.icon), el('span', '', item.label));
        b.addEventListener('click', () => {
          closeCtx();
          item.action();
        });
        nodes.push(b);
      }
    }
    menu.replaceChildren(...nodes);
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
    menu.style.top = Math.max(48, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
    const first = menu.querySelector('.ctx-item');
    if (first) first.focus();
  }

  function eggerMenu(g, x, y) {
    openCtx(x, y, [
      { icon: 'eye', label: 'Open', action: () => openEgger(g.id) },
      { icon: 'edit', label: 'Rename', action: () => openGroup({ id: g.id }) },
      { swatches: (color) => updateEgger(g.id, { color }), current: g.color },
      { icon: 'image', label: g.logo ? 'Change image' : 'Add image', action: () => pickEggerLogo(g.id) },
      g.logo ? { icon: 'x', label: 'Remove image', action: () => updateEgger(g.id, { logo: '' }) } : null,
      'sep',
      { icon: 'export', label: 'Create Crocky', action: () => openShare({ kind: 'egger', id: g.id }) },
      { icon: 'hammer', label: 'Break it', purple: true, action: () => askBreak(g.id, false) },
    ]);
  }

  function keeperMenu(k, x, y, inPopup) {
    openCtx(x, y, [
      { icon: 'eye', label: 'Open', action: () => (inPopup ? openFromEgger(k.id) : openPanel(k.id)) },
      { icon: 'user', label: 'Copy username', action: () => copy(k.username, 'Username') },
      { icon: 'copy', label: 'Copy password', action: () => copy(k.password, 'Password') },
      'sep',
      { icon: 'export', label: 'Create Crocky', action: () => openShare({ kind: 'keeper', id: k.id }) },
      k.egger ? { icon: 'out', label: 'Take out of this Egger', action: () => takeOut(k.id) } : null,
      { icon: 'trash', label: 'Delete', danger: true, action: () => askDelete(k.id) },
    ]);
  }

  // ------------------------------------------------------------ drag and drop
  // Keeper onto Keeper: a new Egger. Keeper onto Egger: it goes inside. Near an edge: reorder.
  // Press and hold an Egger without moving: break it.
  function clearDropMarks() {
    if (drag && drag.target) drag.target.node.classList.remove('is-drop-into', 'is-drop-merge', 'is-drop-before', 'is-drop-after');
  }

  function cancelDrag() {
    if (!drag) return;
    clearTimeout(drag.hold);
    cancelAnimationFrame(drag.frame);
    clearDropMarks();
    drag.node.classList.remove('is-dragging', 'is-holding');
    if (drag.ghost) drag.ghost.remove();
    document.body.classList.remove('is-dragging');
    drag = null;
  }

  function targetAt(x, y) {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return null;
    const egg = hit.closest('.egg[data-egger]');
    if (drag.kind === 'keeper') {
      if (egg) return { type: 'into', id: egg.dataset.egger, node: egg };
      const c = hit.closest('.card[data-keeper]');
      if (!c || c.dataset.keeper === drag.id) return null;
      const r = c.getBoundingClientRect();
      const t = (x - r.left) / r.width;
      if (t > 0.28 && t < 0.72) return { type: 'merge', id: c.dataset.keeper, node: c };
      return { type: t <= 0.28 ? 'before' : 'after', id: c.dataset.keeper, node: c };
    }
    if (!egg || egg.dataset.egger === drag.id) return null;
    const r = egg.getBoundingClientRect();
    return { type: x < r.left + r.width / 2 ? 'before' : 'after', id: egg.dataset.egger, node: egg };
  }

  function moveDrag() {
    const d = drag;
    d.ghost.style.transform = 'translate(' + (d.x - d.dx) + 'px,' + (d.y - d.dy) + 'px) rotate(2.500deg) scale(1.030)';
    const next = targetAt(d.x, d.y);
    if (d.target && (!next || next.node !== d.target.node || next.type !== d.target.type)) clearDropMarks();
    d.target = next;
    if (next) next.node.classList.add('is-drop-' + next.type);
  }

  function beginDrag() {
    const d = drag;
    clearTimeout(d.hold);
    closeCtx();
    closeFabMenu();
    const r = d.node.getBoundingClientRect();
    d.dx = d.startX - r.left;
    d.dy = d.startY - r.top;
    d.ghost = d.node.cloneNode(true);
    d.ghost.classList.add('drag-ghost');
    d.ghost.classList.remove('is-holding');
    d.ghost.removeAttribute('tabindex');
    d.ghost.style.width = r.width + 'px';
    d.ghost.style.height = r.height + 'px';
    document.body.appendChild(d.ghost);
    d.node.classList.remove('is-holding');
    d.node.classList.add('is-dragging');
    document.body.classList.add('is-dragging');
    d.active = true;
    // Near the top or bottom edge the page scrolls, so far-away targets stay reachable.
    const view = $('view-app');
    const tick = () => {
      if (!drag || drag !== d) return;
      const edge = 90;
      const speed = d.y < edge + 40 ? -14 : d.y > window.innerHeight - edge ? 14 : 0;
      if (speed) {
        const top = view.scrollTop;
        view.scrollTop = top + speed;
        if (view.scrollTop !== top) moveDrag();
      }
      d.frame = requestAnimationFrame(tick);
    };
    d.frame = requestAnimationFrame(tick);
  }

  function reordered(list, id, targetId, where) {
    const item = list.find((x) => x.id === id);
    const rest = list.filter((x) => x.id !== id);
    const i = rest.findIndex((x) => x.id === targetId);
    if (!item || i < 0) return list;
    rest.splice(where === 'after' ? i + 1 : i, 0, item);
    return rest;
  }

  async function dropDrag() {
    const d = drag;
    const t = d.target;
    cancelDrag();
    if (!t || !vault) return;
    if (d.kind === 'egger') {
      await organize('Eggers reordered', () => (vault.eggers = reordered(vault.eggers, d.id, t.id, t.type)));
      return;
    }
    const k = keeperOf(d.id);
    if (!k) return;
    if (t.type === 'into') {
      const g = eggerOf(t.id);
      if (!g) return;
      const ok = await organize('"' + keeperLabel(k) + '" moved into ' + eggerLabel(g), () => {
        vault.keepers = vault.keepers.map((x) => (x.id === k.id ? { ...x, egger: g.id } : x));
      });
      if (ok) {
        toast('"' + keeperLabel(k) + '" is now inside ' + eggerLabel(g));
        const node = document.querySelector('.egg[data-egger="' + g.id + '"]');
        if (node) node.classList.add('is-fed');
      }
    } else if (t.type === 'merge') {
      const other = keeperOf(t.id);
      if (!other) return;
      const now = Date.now();
      const egger = { id: newId(), name: nextEggerName(), color: '', logo: '', createdAt: now, updatedAt: now };
      const ok = await organize('Egger "' + egger.name + '" created', () => {
        vault.eggers = vault.eggers.concat([egger]);
        vault.keepers = vault.keepers.map((x) => (x.id === k.id || x.id === other.id ? { ...x, egger: egger.id } : x));
      });
      if (ok) openGroup({ id: egger.id, fresh: true });
    } else {
      await organize('Keepers reordered', () => (vault.keepers = reordered(vault.keepers, d.id, t.id, t.type)));
    }
  }

  $('board').addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !vault || drag) return;
    const node = e.target.closest('.card[data-keeper], .egg[data-egger]');
    if (!node || e.target.closest('.icon-btn')) return;
    const kind = node.dataset.egger ? 'egger' : 'keeper';
    drag = { kind, id: node.dataset.egger || node.dataset.keeper, node, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, active: false, held: false, target: null, ghost: null, hold: null, frame: 0 };
    if (kind === 'egger') {
      node.classList.add('is-holding');
      const d = drag;
      d.hold = setTimeout(() => {
        if (drag !== d || d.active) return;
        d.held = true;
        node.classList.remove('is-holding');
        askBreak(d.id, false);
      }, HOLD_MS);
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!drag || drag.held) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_START) return;
      beginDrag();
    }
    moveDrag();
  });

  window.addEventListener('pointerup', () => {
    if (!drag) return;
    if (drag.active || drag.held) {
      // the click that follows this release belongs to the drag (or the hold), not to the item
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
    }
    if (drag.active) dropDrag();
    else cancelDrag();
  });
  window.addEventListener('pointercancel', cancelDrag);
  window.addEventListener('blur', cancelDrag);

  document.addEventListener(
    'click',
    (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true
  );

  // ------------------------------------------------------------ events
  $('tab-login').addEventListener('click', () => setMode('login'));
  $('tab-register').addEventListener('click', () => setMode('register'));
  authForm.addEventListener('submit', submitAuth);
  authPass.addEventListener('input', updateStrength);

  $('file-pick').addEventListener('click', async () => {
    authError.hidden = true;
    const res = await api.pickShareFile();
    if (!res.ok) return showError(authError, res.error);
    if (res.data) setPickedFile(res.data);
  });
  $('file-clear').addEventListener('click', () => {
    api.clearShareFile();
    setPickedFile(null);
  });

  document.addEventListener('click', (e) => {
    if (!$('ctx').hidden && !e.target.closest('#ctx')) closeCtx();
    if (!$('fab-menu').hidden && !e.target.closest('#fab-menu, #fab')) closeFabMenu();
    const t = e.target.closest('[data-toggle], [data-copy], [data-add], [data-close-modal], [data-collapse]');
    if (!t) return;
    if (t.dataset.toggle) setReveal(t, $(t.dataset.toggle).type === 'password');
    else if (t.dataset.copy) copy($(t.dataset.copy).value, t.dataset.copy === 'k-password' ? 'Password' : 'Username');
    else if ('add' in t.dataset) openPanel(null);
    else if ('closeModal' in t.dataset) closeModal();
    else if (t.dataset.collapse) {
      const sec = $(t.dataset.collapse);
      const collapsed = sec.classList.toggle('is-collapsed');
      t.setAttribute('aria-expanded', String(!collapsed));
    }
  });

  document.addEventListener('contextmenu', (e) => {
    if (!vault) return;
    const egg = e.target.closest('.egg[data-egger]');
    const item = e.target.closest('.card[data-keeper], .erow[data-keeper]');
    if (!egg && !item) return closeCtx();
    e.preventDefault();
    cancelDrag();
    const g = egg && eggerOf(egg.dataset.egger);
    const k = item && keeperOf(item.dataset.keeper);
    if (g) eggerMenu(g, e.clientX, e.clientY);
    else if (k) keeperMenu(k, e.clientX, e.clientY, item.classList.contains('erow'));
  });
  $('view-app').addEventListener('scroll', closeCtx, { passive: true });
  window.addEventListener('resize', closeCtx);

  $('btn-settings').addEventListener('click', openSettings);
  $('btn-lock').addEventListener('click', () => lock());
  $('btn-share').addEventListener('click', () => openShare({ kind: 'all' }));
  $('btn-load').addEventListener('click', loadCrocky);
  $('share-step-1').addEventListener('submit', exportShare);

  $('fab').addEventListener('click', toggleFabMenu);
  $('fab-keeper').addEventListener('click', () => openPanel(null));
  $('fab-group').addEventListener('click', () => openGroup({}));
  $('group-form').addEventListener('submit', saveGroup);

  $('egger-rename').addEventListener('click', () => {
    const id = openEggerId;
    openGroup({ id });
    returnEgger = id;
  });
  $('egger-add').addEventListener('click', () => openFromEgger(null));
  $('egger-share').addEventListener('click', () => openShare({ kind: 'egger', id: openEggerId }));
  $('egger-break').addEventListener('click', () => askBreak(openEggerId, true));
  $('egger-logo').addEventListener('click', () => pickEggerLogo(openEggerId));
  $('egger-logo-remove').addEventListener('click', () => updateEgger(openEggerId, { logo: '' }));
  $('egger-logo-file').addEventListener('change', async () => {
    const input = $('egger-logo-file');
    const id = logoTarget;
    const file = input.files[0];
    input.value = '';
    logoTarget = null;
    const data = await readLogo(file);
    if (data && vault && (await updateEgger(id, { logo: data }))) toast('Image added to the Egger');
  });

  $('break-no').addEventListener('click', () => closeModal());
  $('break-yes').addEventListener('click', breakEgger);

  $('set-autolock').addEventListener('change', () => saveSettings({ autoLock: $('set-autolock').checked }));
  $('set-minutes').addEventListener('input', () => showMinutes(Number($('set-minutes').value)));
  $('set-minutes').addEventListener('change', () => saveSettings({ lockMinutes: Number($('set-minutes').value) }));
  $('set-syslock').addEventListener('change', () => saveSettings({ lockOnSystemLock: $('set-syslock').checked }));
  $('set-assistant').addEventListener('change', toggleAssistant);
  $('set-autostart').addEventListener('change', async () => {
    const res = await api.setAutoStart($('set-autostart').checked);
    if (res.ok) $('set-autostart').checked = res.data.on;
  });
  $('pin-input').addEventListener('input', () => {
    $('pin-input').value = $('pin-input').value.replace(/\D/g, '').slice(0, 4);
  });
  $('pin-form').addEventListener('submit', savePin);
  $('pin-clear').addEventListener('click', clearPin);
  $('set-lock').addEventListener('click', () => lock());
  $('set-quit').addEventListener('click', () => api.quit());

  $('keeper-form').addEventListener('submit', saveKeeper);
  $('panel-close').addEventListener('click', () => closePanel(false));
  $('k-cancel').addEventListener('click', () => closePanel(false));
  $('panel-backdrop').addEventListener('click', () => closePanel(false));
  $('discard-no').addEventListener('click', () => ($('discard-bar').hidden = true));
  $('discard-yes').addEventListener('click', () => closePanel(true));
  $('k-delete').addEventListener('click', () => askDelete());
  $('confirm-no').addEventListener('click', () => closeModal());
  $('confirm-yes').addEventListener('click', () => confirmAction && confirmAction());
  $('modal-backdrop').addEventListener('mousedown', (e) => {
    if (e.target === $('modal-backdrop')) closeModal();
  });

  const logoFile = $('logo-file');
  const logoPick = $('logo-pick');
  $('logo-load').addEventListener('click', () => logoFile.click());
  logoPick.addEventListener('click', () => logoFile.click());
  $('logo-remove').addEventListener('click', () => setLogo(''));
  logoFile.addEventListener('change', () => {
    useLogoFile(logoFile.files[0]);
    logoFile.value = '';
  });
  for (const evt of ['dragenter', 'dragover']) {
    logoPick.addEventListener(evt, (e) => {
      e.preventDefault();
      logoPick.classList.add('is-drop');
    });
  }
  logoPick.addEventListener('dragleave', () => logoPick.classList.remove('is-drop'));
  logoPick.addEventListener('drop', (e) => {
    e.preventDefault();
    logoPick.classList.remove('is-drop');
    useLogoFile(e.dataTransfer.files[0]);
  });
  // Dropping a file anywhere else must never navigate away from the app.
  for (const evt of ['dragover', 'drop']) window.addEventListener(evt, (e) => e.preventDefault());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (drag) cancelDrag();
      else if (!$('ctx').hidden) closeCtx();
      else if (!$('fab-menu').hidden) closeFabMenu();
      else if (!$('modal-backdrop').hidden) closeModal();
      else if (!panel.hidden) closePanel(false);
      return;
    }
    if (!vault || !(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    const calm = panel.hidden && $('modal-backdrop').hidden;
    if (key === 'l') {
      e.preventDefault();
      lock();
    } else if (key === 'n' && calm) {
      e.preventDefault();
      openPanel(null);
    } else if (key === 's' && !panel.hidden) {
      e.preventDefault();
      $('keeper-form').requestSubmit();
    } else if (key === 'z' && !e.shiftKey && calm && !e.target.closest('input, textarea')) {
      e.preventDefault();
      undo();
    }
  });

  for (const evt of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(evt, resetIdle, { passive: true });
  api.onLocked((reason) => {
    if (vault) lockUi(reason === 'tray' ? 'CrockyPass is locked' : 'Locked because your computer was locked');
    else setPickedFile(null);
  });

  api.onIncomingFile(checkIncoming);

  setMode('login');
  authUser.focus();
  checkIncoming();
})();
