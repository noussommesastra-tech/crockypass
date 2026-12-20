'use strict';
/* CrockyPass interface. All secrets are encrypted in the main process;
   this file only ever holds the decrypted Keepers while the vault is open. */
(() => {
  const api = window.crocky;
  const $ = (id) => document.getElementById(id);
  const IDLE_LOCK_MS = 10 * 60 * 1000;
  const LOGO_SIZE = 192;
  const LOGO_MAX_CHARS = 380000;

  let vault = null;      // { v, keepers: [...] } while unlocked
  let mode = 'login';    // 'login' | 'register'
  let editingId = null;  // id of the Keeper open in the panel (null = new)
  let draftLogo = '';
  let snapshot = '';
  let toastTimer = null;
  let idleTimer = null;
  let confirmAction = null;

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

  function countLabel(n) {
    return n === 1 ? '1 Keeper' : n + ' Keepers';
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
    render();
    resetIdle();
  }

  function lockUi(message) {
    vault = null;
    editingId = null;
    draftLogo = '';
    snapshot = '';
    clearTimeout(idleTimer);
    clearTimeout(toastTimer);
    $('toast').hidden = true;
    closePanel(true);
    closeModal();
    $('grid').replaceChildren();
    for (const id of ['k-name', 'k-username', 'k-password', 'k-notes', 'share-password']) $(id).value = '';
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

  function resetIdle() {
    if (!vault) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => lock('Locked after 10 minutes of inactivity'), IDLE_LOCK_MS);
  }

  // ------------------------------------------------------------ keepers grid
  function render() {
    const grid = $('grid');
    const keepers = vault.keepers;
    const n = keepers.length;
    $('keeper-count').textContent = (n === 1 ? '1 Keeper' : n + ' Keepers') + ' · encrypted on this device';
    $('empty').hidden = n > 0;
    grid.hidden = n === 0;
    $('fab').hidden = n === 0;

    const nodes = [];
    keepers.forEach((k, i) => nodes.push(card(k, i)));
    const add = el('button', 'card card-add');
    add.type = 'button';
    add.dataset.add = '';
    add.style.animationDelay = Math.min(n, 12) * 35 + 'ms';
    const plus = el('span', 'plus');
    plus.appendChild(icon('plus'));
    add.append(plus, el('span', '', 'New Keeper'));
    nodes.push(add);
    grid.replaceChildren(...nodes);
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

  function card(k, i) {
    const c = el('article', 'card');
    c.tabIndex = 0;
    c.setAttribute('role', 'button');
    c.setAttribute('aria-label', 'Open Keeper ' + (k.name || k.username || 'without a name'));
    c.style.animationDelay = Math.min(i, 12) * 35 + 'ms';

    const text = el('div', 'card-text');
    text.append(el('div', 'card-name', k.name || 'Untitled Keeper'), el('div', 'card-user', k.username || 'No username'));

    const foot = el('div', 'card-foot');
    foot.appendChild(el('span', 'card-dots', k.password ? '••••••••' : ''));
    const copyUser = el('button', 'icon-btn');
    copyUser.type = 'button';
    copyUser.title = 'Copy username';
    copyUser.setAttribute('aria-label', 'Copy username');
    copyUser.appendChild(icon('user'));
    copyUser.addEventListener('click', (e) => {
      e.stopPropagation();
      copy(k.username, 'Username');
    });
    const copyPass = el('button', 'icon-btn');
    copyPass.type = 'button';
    copyPass.title = 'Copy password';
    copyPass.setAttribute('aria-label', 'Copy password');
    copyPass.appendChild(icon('copy'));
    copyPass.addEventListener('click', (e) => {
      e.stopPropagation();
      copy(k.password, 'Password');
    });
    foot.append(copyUser, copyPass);

    c.append(logoNode(k, 'card-logo'), text, foot);
    c.addEventListener('click', () => openPanel(k.id));
    c.addEventListener('keydown', (e) => {
      if (e.target === c && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openPanel(k.id);
      }
    });
    return c;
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

  function openPanel(id) {
    if (!vault) return;
    const k = id ? vault.keepers.find((x) => x.id === id) : null;
    editingId = k ? k.id : null;
    $('panel-title').textContent = k ? 'Keeper' : 'New Keeper';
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
  }

  async function persist(previous) {
    const res = await api.save(vault);
    if (res.ok) return true;
    vault.keepers = previous;
    render();
    if (res.code === 'LOCKED') lockUi('Your vault was locked');
    else toast('Could not save. Your change was not stored', true);
    return false;
  }

  async function saveKeeper(e) {
    e.preventDefault();
    if (!vault) return;
    const now = Date.now();
    const previous = vault.keepers.slice();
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
    if (isNew) vault.keepers = previous.concat([{ id: newId(), createdAt: now, ...values }]);
    else vault.keepers = previous.map((k) => (k.id === editingId ? { ...k, ...values } : k));

    busy($('k-save'), true);
    const ok = await persist(previous);
    busy($('k-save'), false);
    if (!ok) return;
    closePanel(true);
    render();
    toast(isNew ? 'Keeper added' : 'Keeper saved');
  }

  function askDelete() {
    const k = vault.keepers.find((x) => x.id === editingId);
    if (!k) return;
    $('confirm-text').textContent = '"' + (k.name || k.username || 'Untitled Keeper') + '" will be removed for good. This cannot be undone.';
    confirmAction = async () => {
      const previous = vault.keepers.slice();
      vault.keepers = previous.filter((x) => x.id !== k.id);
      closeModal();
      if (!(await persist(previous))) return;
      closePanel(true);
      render();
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

  async function useLogoFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type) || file.size > 25 * 1024 * 1024) return toast('Please choose an image file', true);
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
      if (data.length > LOGO_MAX_CHARS) return toast('That image is too large', true);
      setLogo(data);
    } catch {
      toast('That image could not be read', true);
    }
  }

  // ------------------------------------------------------------ modals
  function openModal(id) {
    for (const m of document.querySelectorAll('.modal')) m.hidden = m.id !== id;
    $('modal-backdrop').hidden = false;
  }

  function closeModal() {
    $('modal-backdrop').hidden = true;
    for (const m of document.querySelectorAll('.modal')) m.hidden = true;
    $('share-password').value = '';
    confirmAction = null;
  }

  function openShare() {
    if (!vault) return;
    if (!vault.keepers.length) return toast('Add a Keeper first, then you can create a Crocky file');
    $('share-step-1').hidden = false;
    $('share-step-2').hidden = true;
    $('share-error').hidden = true;
    $('share-password').value = '';
    openModal('share-modal');
    $('share-password').focus();
  }

  async function exportShare(e) {
    e.preventDefault();
    const btn = $('share-create');
    const pw = $('share-password').value;
    if (!pw) return showError($('share-error'), 'Enter your password to continue.');
    $('share-error').hidden = true;
    busy(btn, true);
    const res = await api.exportShareFile(pw, vault);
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

  // ---- Load Crocky: bring the Keepers of a .crocky file into the open vault
  function sameKeeper(a, b) {
    return a.name === b.name && a.username === b.username && a.password === b.password && a.notes === b.notes && a.logo === b.logo;
  }

  async function mergeKeepers(name, incoming) {
    if (!vault) return;
    const previous = vault.keepers.slice();
    const ids = new Set(previous.map((k) => k.id));
    const added = [];
    for (const k of incoming) {
      // identical Keepers are skipped, so loading the same file twice never duplicates
      if (previous.some((p) => sameKeeper(p, k)) || added.some((p) => sameKeeper(p, k))) continue;
      const id = ids.has(k.id) ? newId() : k.id;
      ids.add(id);
      added.push({ ...k, id });
    }
    if (!added.length) return toast(incoming.length ? 'Nothing new: those Keepers are already here' : 'That file has no Keepers');
    vault.keepers = previous.concat(added);
    if (!(await persist(previous))) return;
    render();
    const skipped = incoming.length - added.length;
    toast(countLabel(added.length) + ' loaded from ' + name + (skipped ? ' (' + skipped + ' already here)' : ''));
  }

  async function loadCrocky() {
    if (!vault) return;
    const res = await api.loadShareFile();
    if (!res.ok) {
      if (res.code === 'LOCKED') return lockUi('Your vault was locked');
      return toast(res.error || 'That file could not be loaded', true);
    }
    if (res.data) await mergeKeepers(res.data.name, res.data.keepers); // null = dialog cancelled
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
    if (res.data) await mergeKeepers(res.data.name, res.data.keepers);
  }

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
    const t = e.target.closest('[data-toggle], [data-copy], [data-add], [data-close-modal]');
    if (!t) return;
    if (t.dataset.toggle) setReveal(t, $(t.dataset.toggle).type === 'password');
    else if (t.dataset.copy) copy($(t.dataset.copy).value, t.dataset.copy === 'k-password' ? 'Password' : 'Username');
    else if ('add' in t.dataset) openPanel(null);
    else if ('closeModal' in t.dataset) closeModal();
  });

  $('btn-lock').addEventListener('click', () => lock());
  $('btn-share').addEventListener('click', openShare);
  $('btn-load').addEventListener('click', loadCrocky);
  $('share-step-1').addEventListener('submit', exportShare);

  $('keeper-form').addEventListener('submit', saveKeeper);
  $('panel-close').addEventListener('click', () => closePanel(false));
  $('k-cancel').addEventListener('click', () => closePanel(false));
  $('panel-backdrop').addEventListener('click', () => closePanel(false));
  $('discard-no').addEventListener('click', () => ($('discard-bar').hidden = true));
  $('discard-yes').addEventListener('click', () => closePanel(true));
  $('k-delete').addEventListener('click', askDelete);
  $('confirm-no').addEventListener('click', closeModal);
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
      if (!$('modal-backdrop').hidden) closeModal();
      else if (!panel.hidden) closePanel(false);
      return;
    }
    if (!vault || !(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'l') {
      e.preventDefault();
      lock();
    } else if (key === 'n' && panel.hidden && $('modal-backdrop').hidden) {
      e.preventDefault();
      openPanel(null);
    } else if (key === 's' && !panel.hidden) {
      e.preventDefault();
      $('keeper-form').requestSubmit();
    }
  });

  for (const evt of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(evt, resetIdle, { passive: true });
  api.onLocked(() => {
    if (vault) lockUi('Locked because your computer was locked');
    else setPickedFile(null);
  });

  api.onIncomingFile(checkIncoming);

  setMode('login');
  authUser.focus();
  checkIncoming();
})();
