// CrockyPass vault: everything written to disk is encrypted with ChaCha20-Poly1305.
//
//   password + username --scrypt--> 256-bit key
//   vault JSON --deflate--> ChaCha20-Poly1305 (random 96-bit nonce, header authenticated)
//
// No key is stored anywhere: it only exists in memory while a vault is open,
// and it can only be rebuilt from the right username + password.
//
// Vaults created by CrockyPass 1.0.0 used Blowfish (format version 1). They are
// still readable, and are rewritten in the current format the first time they open.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const aead = require('./chacha20poly1305');
const { Blowfish } = require('./blowfish');

const MAGIC = Buffer.from('CRKY');
const VERSION = 2;         // ChaCha20-Poly1305
const LEGACY_VERSION = 1;  // Blowfish-CBC + HMAC-SHA-512, read-only
const SALT_LEN = 32;
const HEADER_LEN = MAGIC.length + 4 + SALT_LEN; // magic | ver | log2N | r | p | salt
const { KEY_LEN, NONCE_LEN, TAG_LEN } = aead;
const KDF = { logN: 17, r: 8, p: 1 }; // scrypt, ~128 MB of memory per guess
const LEGACY_BACKUP_DIR = 'backup-before-1.0.1'; // untouched copies of 1.0.0 vaults, kept next to the vaults

const SHARE_MAGIC = Buffer.from('CRKS');
const SHARE_VERSION = 2;
const SHARE_SECRET_LEN = 32;
const SHARE_HEADER_LEN = SHARE_MAGIC.length + 1 + SHARE_SECRET_LEN;

const LIMITS = { keepers: 2000, eggers: 500, line: 512, notes: 20000, logo: 400000 };
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const B64_RE = /^[A-Za-z0-9+/=]{16,128}$/;
const LOCK_MINUTES = { min: 1, max: 40, normal: 10 };
const PIN_RE = /^\d{4}$/;
const PIN_KDF = { logN: 15, r: 8, p: 1 };

class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function normalizeUsername(username) {
  return String(username).normalize('NFKC').trim().toLowerCase();
}

function vaultFileName(username) {
  const h = crypto.createHash('sha256').update('CrockyPass/v1/user:' + normalizeUsername(username)).digest('hex');
  return h.slice(0, 40) + '.crocky';
}

function scrypt(password, salt, params, length) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      Buffer.from(String(password).normalize('NFKC'), 'utf8'),
      salt,
      length,
      { N: 2 ** params.logN, r: params.r, p: params.p, maxmem: 512 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });
}

/** The username is mixed into the salt, so the key depends on both username and password. */
function deriveKey(username, password, salt, params) {
  const userSalt = Buffer.concat([salt, crypto.createHash('sha256').update('CrockyPass/v2/key:' + normalizeUsername(username)).digest()]);
  return scrypt(password, userSalt, params, KEY_LEN);
}

// ---- ChaCha20-Poly1305: the header is authenticated too, so no byte of a file can be changed

function seal(key, header, plain) {
  const nonce = crypto.randomBytes(NONCE_LEN);
  return Buffer.concat([header, nonce, aead.encrypt(key, nonce, plain, header)]);
}

function open(key, blob, headerLen) {
  if (blob.length < headerLen + NONCE_LEN + TAG_LEN) throw new VaultError('CORRUPT', 'File is too short');
  const header = blob.subarray(0, headerLen);
  const nonce = blob.subarray(headerLen, headerLen + NONCE_LEN);
  try {
    return aead.decrypt(key, nonce, blob.subarray(headerLen + NONCE_LEN), header);
  } catch {
    throw new VaultError('AUTH', 'Authentication failed');
  }
}

// ---- Legacy reader for CrockyPass 1.0.0 vaults (Blowfish-448-CBC + HMAC-SHA-512)

const LEGACY = { bfKey: 56, macKey: 64, iv: 8, mac: 64 };

async function openLegacy(username, password, blob, salt, params) {
  const userSalt = Buffer.concat([salt, crypto.createHash('sha256').update(normalizeUsername(username)).digest()]);
  const raw = await scrypt(password, userSalt, params, LEGACY.bfKey + LEGACY.macKey);
  try {
    if (blob.length < HEADER_LEN + LEGACY.iv + 8 + LEGACY.mac) throw new VaultError('CORRUPT', 'File is too short');
    const body = blob.subarray(0, blob.length - LEGACY.mac);
    const mac = blob.subarray(blob.length - LEGACY.mac);
    const expect = crypto.createHmac('sha512', raw.subarray(LEGACY.bfKey)).update(body).digest();
    if (!crypto.timingSafeEqual(mac, expect)) throw new VaultError('AUTH', 'Authentication failed');
    const bf = new Blowfish(Buffer.from(raw.subarray(0, LEGACY.bfKey)));
    try {
      return bf.decryptCBC(body.subarray(HEADER_LEN + LEGACY.iv), body.subarray(HEADER_LEN, HEADER_LEN + LEGACY.iv));
    } finally {
      bf.destroy();
    }
  } finally {
    raw.fill(0);
  }
}

// ---- Vault contents

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function cleanId(value, seen) {
  let id = str(value, 64).replace(/[^A-Za-z0-9_-]/g, '');
  if (!id || seen.has(id)) id = crypto.randomUUID();
  seen.add(id);
  return id;
}

function cleanLogo(value) {
  return typeof value === 'string' && value.length <= LIMITS.logo && LOGO_RE.test(value) ? value : '';
}

function stamp(value) {
  return Number.isFinite(value) ? value : Date.now();
}

/** Settings travel inside the encrypted vault, so they belong to one account. */
function sanitizeSettings(s) {
  s = s && typeof s === 'object' ? s : {};
  const minutes = Number.isFinite(s.lockMinutes) ? Math.round(s.lockMinutes) : LOCK_MINUTES.normal;
  const pin = s.pin && typeof s.pin === 'object' && B64_RE.test(s.pin.salt) && B64_RE.test(s.pin.hash) ? { salt: s.pin.salt, hash: s.pin.hash } : null;
  return {
    autoLock: s.autoLock !== false,
    lockMinutes: Math.min(LOCK_MINUTES.max, Math.max(LOCK_MINUTES.min, minutes)),
    lockOnSystemLock: s.lockOnSystemLock !== false,
    assistant: s.assistant === true && !!pin,
    pin, // scrypt hash of the Instant PIN, never the PIN itself
  };
}

/**
 * Accept only the known shape, so nothing unexpected is ever stored or shown.
 * A share file (share = true) carries Keepers and Eggers only, never settings.
 */
function sanitize(data, share) {
  const eggerList = data && Array.isArray(data.eggers) ? data.eggers.slice(0, LIMITS.eggers) : [];
  const eggerIds = new Set();
  const eggers = [];
  for (const g of eggerList) {
    if (!g || typeof g !== 'object') continue;
    const given = str(g.id, 64);
    const id = cleanId(g.id, eggerIds);
    if (id !== given) continue; // a broken id would orphan its Keepers: drop the Egger, keep the Keepers
    eggers.push({
      id,
      name: str(g.name, 80),
      color: typeof g.color === 'string' && COLOR_RE.test(g.color) ? g.color.toLowerCase() : '',
      logo: cleanLogo(g.logo),
      createdAt: stamp(g.createdAt),
      updatedAt: stamp(g.updatedAt),
    });
  }
  const known = new Set(eggers.map((g) => g.id));

  const list = data && Array.isArray(data.keepers) ? data.keepers.slice(0, LIMITS.keepers) : [];
  const seen = new Set();
  const keepers = [];
  for (const k of list) {
    if (!k || typeof k !== 'object') continue;
    keepers.push({
      id: cleanId(k.id, seen),
      name: str(k.name, LIMITS.line),
      logo: cleanLogo(k.logo),
      username: str(k.username, LIMITS.line),
      password: str(k.password, LIMITS.line),
      notes: str(k.notes, LIMITS.notes),
      egger: typeof k.egger === 'string' && known.has(k.egger) ? k.egger : '',
      createdAt: stamp(k.createdAt),
      updatedAt: stamp(k.updatedAt),
    });
  }
  const out = { v: 2, keepers, eggers };
  if (!share) out.settings = sanitizeSettings(data && data.settings);
  return out;
}

function pack(data, share) {
  return zlib.deflateRawSync(Buffer.from(JSON.stringify(sanitize(data, share)), 'utf8'), { level: 9 });
}

function unpack(plain, share) {
  const json = zlib.inflateRawSync(plain, { maxOutputLength: 512 * 1024 * 1024 });
  return sanitize(JSON.parse(json.toString('utf8')), share);
}

// ---- Instant PIN: only a salted scrypt hash is kept, inside the encrypted vault

async function makePin(pin) {
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw new VaultError('INPUT', 'The PIN must be 4 digits');
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pin, salt, PIN_KDF, 32);
  return { salt: salt.toString('base64'), hash: hash.toString('base64') };
}

async function checkPin(pin, record) {
  if (typeof pin !== 'string' || !PIN_RE.test(pin) || !record) return false;
  const want = Buffer.from(record.hash, 'base64');
  const got = await scrypt(pin, Buffer.from(record.salt, 'base64'), PIN_KDF, want.length || 32);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

function validParams(p) {
  return p.logN >= 14 && p.logN <= 22 && p.r >= 1 && p.r <= 32 && p.p >= 1 && p.p <= 8;
}

class Vault {
  constructor(dir) {
    this.dir = dir;
    this.session = null;
  }

  _path(username) {
    return path.join(this.dir, vaultFileName(username));
  }

  exists(username) {
    return fs.existsSync(this._path(username));
  }

  async _start(username, password) {
    const salt = crypto.randomBytes(SALT_LEN);
    const key = await deriveKey(username, password, salt, KDF);
    this.lock();
    this.session = { file: this._path(username), username: normalizeUsername(username), salt, params: { ...KDF }, key };
  }

  async register(username, password, initialData) {
    if (this.exists(username)) throw new VaultError('EXISTS', 'That username is already registered on this device');
    fs.mkdirSync(this.dir, { recursive: true });
    const data = sanitize(initialData || { keepers: [] });
    await this._start(username, password);
    this.save(data);
    return data;
  }

  async login(username, password) {
    const file = this._path(username);
    let blob = null;
    try {
      blob = fs.readFileSync(file);
    } catch {
      blob = null;
    }
    const known = blob && blob.length > HEADER_LEN && blob.subarray(0, 4).equals(MAGIC);
    if (!known) {
      // Spend the same effort for unknown users, so timing reveals nothing.
      await deriveKey(username, password, Buffer.alloc(SALT_LEN, 7), KDF);
      throw new VaultError('AUTH', 'Wrong username or password');
    }
    const version = blob[4];
    if (version > VERSION) throw new VaultError('CORRUPT', 'This vault was made by a newer CrockyPass. Please update the app.');
    const params = { logN: blob[5], r: blob[6], p: blob[7] };
    if ((version !== VERSION && version !== LEGACY_VERSION) || !validParams(params)) {
      throw new VaultError('CORRUPT', 'Vault file is damaged');
    }
    const salt = Buffer.from(blob.subarray(8, HEADER_LEN));

    if (version === LEGACY_VERSION) return this._upgrade(username, password, blob, salt, params);

    const key = await deriveKey(username, password, salt, params);
    let data;
    try {
      data = unpack(open(key, blob, HEADER_LEN));
    } catch (e) {
      key.fill(0);
      if (e instanceof VaultError && e.code === 'AUTH') throw new VaultError('AUTH', 'Wrong username or password');
      throw new VaultError('CORRUPT', 'Vault file is damaged');
    }
    this.lock();
    this.session = { file, username: normalizeUsername(username), salt, params, key };
    return data;
  }

  /** Open a Blowfish vault from CrockyPass 1.0.0 and rewrite it with ChaCha20-Poly1305. */
  async _upgrade(username, password, blob, salt, params) {
    let data;
    try {
      data = unpack(await openLegacy(username, password, blob, salt, params));
    } catch (e) {
      if (e instanceof VaultError && e.code === 'AUTH') throw new VaultError('AUTH', 'Wrong username or password');
      throw new VaultError('CORRUPT', 'Vault file is damaged');
    }
    const file = this._path(username);
    try {
      // Keep the original 1.0.0 file, byte for byte, before anything is rewritten.
      const backupDir = path.join(this.dir, LEGACY_BACKUP_DIR);
      let backup = path.join(backupDir, path.basename(file));
      fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(backup) && !fs.readFileSync(backup).equals(blob)) backup += '.' + Date.now();
      if (!fs.existsSync(backup)) fs.writeFileSync(backup, blob);
      if (!fs.readFileSync(backup).equals(blob)) throw new Error('backup mismatch');
    } catch {
      throw new VaultError('ERROR', 'Your vault could not be upgraded. Nothing was changed, please try again.');
    }
    await this._start(username, password); // fresh salt and key
    try {
      this.save(data); // verified before it replaces the old file
    } catch (e) {
      this.lock();
      throw new VaultError('ERROR', 'Your vault could not be upgraded. Nothing was changed, please try again.');
    }
    return data;
  }

  save(data) {
    const s = this.session;
    if (!s) throw new VaultError('LOCKED', 'Vault is locked');
    const header = Buffer.concat([MAGIC, Buffer.from([VERSION, s.params.logN, s.params.r, s.params.p]), s.salt]);
    const plain = pack(data);
    const blob = seal(s.key, header, plain);
    // Never replace a good vault with one that cannot be read back.
    const check = open(s.key, blob, HEADER_LEN);
    const fine = check.equals(plain);
    plain.fill(0);
    check.fill(0);
    if (!fine) throw new VaultError('ERROR', 'Encryption self-check failed');
    // Atomic write: never leave a half-written vault behind.
    const tmp = s.file + '.tmp';
    fs.writeFileSync(tmp, blob);
    fs.renameSync(tmp, s.file);
  }

  /** Read the open vault again from disk, with the key already in memory. */
  read() {
    const s = this.session;
    if (!s) throw new VaultError('LOCKED', 'Vault is locked');
    try {
      return unpack(open(s.key, fs.readFileSync(s.file), HEADER_LEN));
    } catch {
      throw new VaultError('CORRUPT', 'Vault file is damaged');
    }
  }

  /** Re-check the password of the open vault (used before sharing). */
  async verifyPassword(password) {
    const s = this.session;
    if (!s) throw new VaultError('LOCKED', 'Vault is locked');
    const key = await deriveKey(s.username, password, s.salt, s.params);
    const ok = this.session === s && crypto.timingSafeEqual(key, s.key);
    key.fill(0);
    return ok;
  }

  lock() {
    if (this.session) {
      this.session.key.fill(0);
      this.session = null;
    }
  }

  get unlocked() {
    return !!this.session;
  }
}

// ---- Share file (.crocky): a one-time, self-contained encrypted copy of a vault ----
// The file carries its own random key, so it opens in any CrockyPass without a
// password. Outside the app it is unreadable; inside it, whoever holds the file
// can load the copy.

function shareKey(secret) {
  return Buffer.from(crypto.hkdfSync('sha512', secret, Buffer.from('CrockyPass/share/v2'), Buffer.alloc(0), KEY_LEN));
}

function createShareFile(data) {
  const secret = crypto.randomBytes(SHARE_SECRET_LEN);
  const header = Buffer.concat([SHARE_MAGIC, Buffer.from([SHARE_VERSION]), secret]);
  return seal(shareKey(secret), header, pack(data, true));
}

function readShareFile(blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 5) throw new VaultError('BADFILE', 'That is not a CrockyPass share file');
  const magic = blob.subarray(0, 4);
  if (magic.equals(MAGIC)) throw new VaultError('BADFILE', 'That file is an account vault, not a share file. Create one with the Create Crocky button.');
  if (!magic.equals(SHARE_MAGIC)) throw new VaultError('BADFILE', 'That is not a CrockyPass share file');
  if (blob[4] > SHARE_VERSION) throw new VaultError('BADFILE', 'That share file was made by a newer CrockyPass');
  if (blob[4] !== SHARE_VERSION) throw new VaultError('BADFILE', 'That share file is not supported');
  try {
    return unpack(open(shareKey(blob.subarray(5, SHARE_HEADER_LEN)), blob, SHARE_HEADER_LEN), true);
  } catch {
    throw new VaultError('BADFILE', 'The share file is incomplete or damaged');
  }
}

module.exports = { Vault, VaultError, createShareFile, readShareFile, sanitize, makePin, checkPin, vaultFileName, normalizeUsername };
