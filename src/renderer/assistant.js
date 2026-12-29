'use strict';
/* Crockstar Assistant: the floating croc. It never holds the vault: after the PIN is checked
   in the main process it asks for names to list, and for one password at a time. */
(() => {
  const api = window.crockstar;
  const $ = (id) => document.getElementById(id);
  const DRAG_START = 5;

  let state = { mode: 'signin', open: false, anchor: 'tl', left: 5 };
  let pin = '';
  let checking = false;
  let view = 'all';     // 'all' | 'groups' | 'egger'
  let egger = null;     // { id, name } while looking inside one Egger
  let openRow = null;   // id of the Keeper whose password is showing
  let listRun = 0;
  let press = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  // ------------------------------------------------------------ state from the main process
  function apply(next) {
    const before = state;
    state = next;
    document.body.className = 'anchor-' + next.anchor + (next.open ? ' is-open' : ' is-closed') + (next.mode === 'signin' ? ' is-signin' : '');
    $('face').title = next.mode === 'signin' ? 'Sign in to CrockyPass to use Crockstar' : next.open ? 'Close' : 'Crockstar: find a password';
    $('panel').hidden = !next.open;
    $('view-pin').hidden = next.mode !== 'pin';
    $('view-blocked').hidden = next.mode !== 'blocked';
    $('view-open').hidden = next.mode !== 'open';
    if (!next.open || next.mode !== 'open') forget();
    if (next.open && next.mode === 'pin' && (!before.open || before.mode !== 'pin')) resetPin('Type your 4 digits');
    if (next.open && next.mode === 'open' && (!before.open || before.mode !== 'open')) {
      view = 'all';
      egger = null;
      $('q').value = '';
      refresh();
      $('q').focus();
    }
  }

  /** Nothing decrypted stays in this page once the panel is closed. */
  function forget() {
    openRow = null;
    listRun++;
    $('list').replaceChildren();
    $('q').value = '';
    $('status').textContent = '';
  }

  // ------------------------------------------------------------ the face: click to open, drag to move
  const face = $('face');
  face.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    press = { x: e.screenX, y: e.screenY, moving: false };
    face.setPointerCapture(e.pointerId);
  });
  face.addEventListener('pointermove', (e) => {
    if (!press || press.moving) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < DRAG_START) return;
    press.moving = true;
    document.body.classList.add('is-moving');
    api.drag(true);
  });
  function release(e) {
    if (!press) return;
    const moved = press.moving;
    press = null;
    document.body.classList.remove('is-moving');
    if (e && face.hasPointerCapture(e.pointerId)) face.releasePointerCapture(e.pointerId);
    if (moved) api.drag(false);
    return moved;
  }
  face.addEventListener('pointerup', async (e) => {
    if (release(e) === false) {
      const res = await api.toggle();
      if (res.ok) apply(res.data);
    }
  });
  face.addEventListener('pointercancel', release);
  face.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      api.toggle().then((res) => res.ok && apply(res.data));
    }
  });
  window.addEventListener('blur', () => release());

  // ------------------------------------------------------------ Instant PIN
  function showPin() {
    const dots = $('pin-dots').children;
    for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('is-on', i < pin.length);
  }

  function resetPin(hint, isError) {
    pin = '';
    checking = false;
    $('pin-dots').classList.remove('is-busy');
    showPin();
    $('pin-hint').textContent = hint;
    $('pin-hint').classList.toggle('is-error', !!isError);
  }

  async function typeDigit(key) {
    if (checking || state.mode !== 'pin' || !state.open) return;
    if (key === 'back') {
      pin = pin.slice(0, -1);
      return showPin();
    }
    if (pin.length >= 4) return;
    pin += key;
    showPin();
    if (pin.length < 4) return;
    checking = true;
    $('pin-dots').classList.add('is-busy');
    const res = await api.unlock(pin);
    pin = '';
    if (res.ok) {
      checking = false;
      $('pin-dots').classList.remove('is-busy');
      return apply(res.data);
    }
    const now = await api.state();
    if (now.ok && now.data.mode !== 'pin') return apply(now.data);
    const left = now.ok ? now.data.left : 0;
    resetPin(res.code === 'PIN' ? 'Wrong PIN. ' + left + (left === 1 ? ' try left' : ' tries left') : res.error || 'Try again', true);
    const dots = $('pin-dots');
    dots.classList.remove('is-wrong');
    void dots.offsetWidth;
    dots.classList.add('is-wrong');
    setTimeout(() => dots.classList.remove('is-wrong'), 500);
  }

  $('keypad').addEventListener('click', (e) => {
    const b = e.target.closest('[data-key]');
    if (b) typeDigit(b.dataset.key);
  });

  // ------------------------------------------------------------ search
  function logo(k) {
    const box = el('span', 'logo');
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

  function secretLine(label, value, id, field) {
    const line = el('div', 'secret-line');
    const copy = el('button', 'icon-btn');
    copy.type = 'button';
    copy.title = 'Copy ' + label.toLowerCase();
    copy.setAttribute('aria-label', 'Copy ' + label.toLowerCase());
    copy.appendChild(icon('copy'));
    copy.addEventListener('click', async () => {
      const res = await api.copy(id, field);
      if (!res.ok) return lost(res);
      if (!res.data) return;
      copy.replaceChildren(icon('check'));
      copy.classList.add('is-done');
      $('status').textContent = label + ' copied. Clipboard clears in 30 seconds';
      setTimeout(() => {
        copy.replaceChildren(icon('copy'));
        copy.classList.remove('is-done');
      }, 1400);
    });
    line.append(el('small', '', label), el('span', '', value || '(empty)'), copy);
    return line;
  }

  /** The PIN session ended in the main process (idle, or the vault was locked): show where we are now. */
  async function lost(res) {
    if (res && res.code !== 'LOCKED') return;
    const now = await api.state();
    if (now.ok) apply(now.data);
  }

  async function toggleRow(row, k) {
    if (openRow === k.id) {
      openRow = null;
      row.classList.remove('is-open');
      const old = row.querySelector('.secret');
      if (old) old.remove();
      return;
    }
    const res = await api.reveal(k.id);
    if (!res.ok) return lost(res);
    for (const other of $('list').querySelectorAll('.row.is-open')) {
      other.classList.remove('is-open');
      const old = other.querySelector('.secret');
      if (old) old.remove();
    }
    openRow = k.id;
    const box = el('div', 'secret');
    box.append(secretLine('Username', res.data.username, k.id, 'username'), secretLine('Password', res.data.password, k.id, 'password'));
    row.classList.add('is-open');
    row.appendChild(box);
    row.scrollIntoView({ block: 'nearest' });
  }

  function keeperRow(k) {
    const row = el('div', 'row');
    const main = el('button', 'row-main');
    main.type = 'button';
    const text = el('span', 'row-text');
    text.append(el('strong', '', k.name || 'Untitled Keeper'), el('small', '', k.username || 'No username'));
    main.append(logo(k), text);
    if (k.egger && view !== 'egger') main.appendChild(el('span', 'tag', k.egger));
    main.appendChild(icon('chevron'));
    main.addEventListener('click', () => toggleRow(row, k));
    row.appendChild(main);
    return row;
  }

  function eggerRow(g) {
    const row = el('div', 'row egg-row');
    const main = el('button', 'row-main');
    main.type = 'button';
    const art = el('span', 'egg-art');
    const img = el('img');
    img.src = 'assets/egg.webp';
    img.alt = '';
    img.draggable = false;
    art.appendChild(img);
    if (g.color) {
      const tint = el('span', 'egg-tint');
      tint.style.backgroundColor = g.color;
      art.appendChild(tint);
    }
    const text = el('span', 'row-text');
    text.append(el('strong', '', g.name || 'Untitled Egger'), el('small', '', g.count === 1 ? '1 Keeper' : g.count + ' Keepers'));
    main.append(art, text);
    if (g.logo) main.appendChild(logo({ logo: g.logo }));
    main.addEventListener('click', () => {
      view = 'egger';
      egger = { id: g.id, name: g.name || 'Untitled Egger' };
      $('q').value = '';
      refresh();
      $('q').focus();
    });
    row.appendChild(main);
    return row;
  }

  async function refresh() {
    const run = ++listRun;
    const q = $('q').value;
    // Typing always searches every Keeper, whatever is on screen.
    if (q.trim() && view === 'groups') view = 'all';
    $('chip-all').classList.toggle('is-on', view === 'all');
    $('chip-groups').classList.toggle('is-on', view !== 'all');
    $('chip-groups').textContent = view === 'egger' ? 'Groups' : 'Show groups';
    $('crumb').hidden = view !== 'egger';
    $('crumb').textContent = egger ? '› ' + egger.name : '';

    const res = await api.list(q, view === 'egger' && egger ? egger.id : '');
    if (run !== listRun) return;
    if (!res.ok) return lost(res);
    openRow = null;
    const { keepers, eggers, total } = res.data;
    let nodes;
    let status;
    if (view === 'groups') {
      nodes = eggers.map(eggerRow);
      status = eggers.length ? (eggers.length === 1 ? '1 group' : eggers.length + ' groups') : '';
      if (!eggers.length) nodes = [el('p', 'empty', 'No groups yet. Drop one Keeper onto another in CrockyPass to make an Egger.')];
    } else {
      nodes = keepers.map(keeperRow);
      status = total > keepers.length ? 'Showing ' + keepers.length + ' of ' + total + '. Keep typing to narrow it down' : total === 1 ? '1 Keeper' : total + ' Keepers';
      if (!keepers.length) nodes = [el('p', 'empty', q.trim() ? 'Nothing matches "' + q.trim() + '"' : view === 'egger' ? 'This egg is empty' : 'No Keepers yet')];
    }
    $('list').replaceChildren(...nodes);
    $('list').scrollTop = 0;
    $('status').textContent = status;
  }

  $('q').addEventListener('input', refresh);
  $('q').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = $('list').querySelector('.row-main');
    if (first) first.click();
  });
  $('chip-all').addEventListener('click', () => {
    view = 'all';
    egger = null;
    refresh();
    $('q').focus();
  });
  $('chip-groups').addEventListener('click', () => {
    view = 'groups';
    egger = null;
    $('q').value = '';
    refresh();
  });

  // ------------------------------------------------------------ closing
  async function close() {
    const res = await api.close();
    if (res.ok) apply(res.data);
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
  });
  $('open-main').addEventListener('click', () => api.openMain());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return void (state.open && close());
    if (!state.open || state.mode !== 'pin' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (/^\d$/.test(e.key)) typeDigit(e.key);
    else if (e.key === 'Backspace') typeDigit('back');
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  for (const evt of ['dragover', 'drop']) window.addEventListener(evt, (e) => e.preventDefault());

  api.onState(apply);
  api.state().then((res) => res.ok && apply(res.data));
})();
