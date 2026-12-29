// Crypto self-test: node scripts/test-crypto.js
// (also runs inside Electron: ELECTRON_RUN_AS_NODE=1 electron scripts/test-crypto.js)
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const aead = require('../src/main/chacha20poly1305');
const { Blowfish } = require('../src/main/blowfish');
const { Vault, createShareFile, readShareFile, vaultFileName, sanitize, makePin, checkPin } = require('../src/main/vault');

const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');
console.log('runtime: ' + (process.versions.electron ? 'Electron ' + process.versions.electron : 'Node ' + process.versions.node));

// 1. ChaCha20-Poly1305: RFC 8439 test vector (section 2.8.2), tampering, and a cross-check
{
  const key = hex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
  const nonce = hex('070000004041424344454647');
  const aad = hex('50515253c0c1c2c3c4c5c6c7');
  const plain = Buffer.from("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
  const sealed = aead.encrypt(key, nonce, plain, aad);
  assert.strictEqual(sealed.length, plain.length + 16);
  assert.strictEqual(sealed.subarray(0, 16).toString('hex'), 'd31a8d34648e60db7b86afbc53ef7ec2', 'ciphertext');
  assert.strictEqual(sealed.subarray(-16).toString('hex'), '1ae10b594f09e26a7e902ecbd0600691', 'tag');
  assert.ok(aead.decrypt(key, nonce, sealed, aad).equals(plain));
  console.log('ok  ChaCha20-Poly1305 matches the RFC 8439 test vector');

  for (let i = 0; i < sealed.length; i += 7) {
    const bad = Buffer.from(sealed);
    bad[i] ^= 0x20;
    assert.throws(() => aead.decrypt(key, nonce, bad, aad), /authentication failed/);
  }
  assert.throws(() => aead.decrypt(key, nonce, sealed, Buffer.from('other aad')), /authentication failed/);
  assert.throws(() => aead.decrypt(crypto.randomBytes(32), nonce, sealed, aad), /authentication failed/);
  assert.throws(() => aead.decrypt(key, crypto.randomBytes(12), sealed, aad), /authentication failed/);
  assert.throws(() => aead.decrypt(key, nonce, sealed.subarray(0, sealed.length - 1), aad), /authentication failed/);
  console.log('ok  any change to data, tag, header, key or nonce is detected');

  // Same answers as the native implementation, when this runtime has one (Node does, Electron does not).
  if (crypto.getCiphers().includes('chacha20-poly1305')) {
    const sizes = [0, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 255, 256, 1000, 4096, 70001];
    let n = 0;
    for (const size of sizes) {
      for (const aadLen of [0, 1, 12, 16, 40, 77]) {
        const k = crypto.randomBytes(32);
        const iv = crypto.randomBytes(12);
        const a = crypto.randomBytes(aadLen);
        const p = crypto.randomBytes(size);
        const c = crypto.createCipheriv('chacha20-poly1305', k, iv, { authTagLength: 16 });
        c.setAAD(a);
        const ref = Buffer.concat([c.update(p), c.final(), c.getAuthTag()]);
        assert.ok(aead.encrypt(k, iv, p, a).equals(ref), 'differs from native at size ' + size);
        assert.ok(aead.decrypt(k, iv, ref, a).equals(p));
        n++;
      }
    }
    console.log('ok  identical to the native ChaCha20-Poly1305 on', n, 'random keys/messages');
  } else {
    console.log('--  no native ChaCha20-Poly1305 in this runtime to cross-check against (this is why CrockyPass ships its own)');
  }
}

// 2. Blowfish (only used to read vaults made by CrockyPass 1.0.0): published ECB test vectors
const VECTORS = [
  ['0000000000000000', '0000000000000000', '4EF997456198DD78'],
  ['FFFFFFFFFFFFFFFF', 'FFFFFFFFFFFFFFFF', '51866FD5B85ECB8A'],
  ['3000000000000000', '1000000000000001', '7D856F9A613063F2'],
  ['1111111111111111', '1111111111111111', '2466DD878B963C9D'],
  ['0123456789ABCDEF', '1111111111111111', '61F9C3802281B096'],
  ['1111111111111111', '0123456789ABCDEF', '7D0CC630AFDA1EC7'],
  ['FEDCBA9876543210', '0123456789ABCDEF', '0ACEAB0FC6A0A28D'],
];
for (const [k, p, c] of VECTORS) {
  const bf = new Blowfish(hex(k));
  assert.strictEqual(bf.encryptBlock(hex(p)).toString('hex').toUpperCase(), c, 'encrypt ' + k);
  assert.strictEqual(bf.decryptBlock(hex(c)).toString('hex').toUpperCase(), p, 'decrypt ' + k);
}
console.log('ok  legacy Blowfish reader matches', VECTORS.length, 'published test vectors');

// Builds a vault file exactly the way CrockyPass 1.0.0 did (Blowfish-448-CBC + HMAC-SHA-512).
function legacyVaultFile(username, password, data) {
  const params = { logN: 17, r: 8, p: 1 };
  const salt = crypto.randomBytes(32);
  const userSalt = Buffer.concat([salt, crypto.createHash('sha256').update(username.normalize('NFKC').trim().toLowerCase()).digest()]);
  const raw = crypto.scryptSync(Buffer.from(password.normalize('NFKC')), userSalt, 120, { N: 2 ** params.logN, r: params.r, p: params.p, maxmem: 512 * 1024 * 1024 });
  const header = Buffer.concat([Buffer.from('CRKY'), Buffer.from([1, params.logN, params.r, params.p]), salt]);
  const iv = crypto.randomBytes(8);
  const ct = new Blowfish(Buffer.from(raw.subarray(0, 56))).encryptCBC(zlib.deflateRawSync(Buffer.from(JSON.stringify(data))), iv);
  const body = Buffer.concat([header, iv, ct]);
  return Buffer.concat([body, crypto.createHmac('sha512', raw.subarray(56)).update(body).digest()]);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crocky-test-'));
  try {
    const sample = {
      keepers: [
        { id: 'a1', name: 'Mail', logo: '', username: 'croc@example.com', password: 'S3cr3t!-pässwörd', notes: 'line 1\nline 2' },
        { id: 'a2', name: 'Bank', logo: 'data:image/png;base64,iVBORw0KGgo=', username: 'croc', password: 'hunter2', notes: '' },
      ],
    };
    const v = new Vault(dir);
    await v.register('Croc', 'correct horse battery', sample);
    v.lock();
    assert.strictEqual(v.unlocked, false);

    // 3. nothing readable on disk
    const files = fs.readdirSync(dir);
    assert.strictEqual(files.length, 1);
    const raw = fs.readFileSync(path.join(dir, files[0]));
    assert.strictEqual(raw[4], 2, 'new vaults use format 2 (ChaCha20-Poly1305)');
    for (const needle of ['croc', 'Croc', 'hunter2', 'S3cr3t', 'Mail', 'Bank', 'keepers', 'password']) {
      assert.strictEqual(raw.includes(Buffer.from(needle)), false, 'plaintext leaked: ' + needle);
      assert.strictEqual(path.basename(files[0], '.crocky').includes(needle), false);
    }
    console.log('ok  vault file is opaque (' + raw.length + ' bytes, no plaintext, username not in file name)');

    // 4. right credentials (username is case-insensitive)
    const back = await v.login('  croc ', 'correct horse battery');
    assert.strictEqual(back.keepers.length, 2);
    assert.strictEqual(back.keepers[0].password, 'S3cr3t!-pässwörd');
    assert.strictEqual(back.keepers[1].logo, 'data:image/png;base64,iVBORw0KGgo=');
    assert.strictEqual(await v.verifyPassword('correct horse battery'), true);
    assert.strictEqual(await v.verifyPassword('nope'), false);
    console.log('ok  correct username + password opens the vault');

    // 5. wrong credentials
    v.lock();
    await assert.rejects(v.login('croc', 'wrong password'), { code: 'AUTH' });
    await assert.rejects(v.login('crocodile', 'correct horse battery'), { code: 'AUTH' });
    await assert.rejects(v.register('CROC', 'another password'), { code: 'EXISTS' });
    assert.throws(() => v.save(sample), { code: 'LOCKED' });
    console.log('ok  wrong password / wrong username / locked vault are rejected');

    // 6. tampering: flip one bit anywhere (header, salt, nonce, data, tag) and it refuses to open
    for (const pos of [5, 9, 41, 50, 60, raw.length - 20, raw.length - 1]) {
      const bad = Buffer.from(raw);
      bad[pos] ^= 1;
      fs.writeFileSync(path.join(dir, files[0]), bad);
      await assert.rejects(v.login('croc', 'correct horse battery'));
    }
    fs.writeFileSync(path.join(dir, files[0]), raw.subarray(0, raw.length - 5));
    await assert.rejects(v.login('croc', 'correct horse battery'));
    fs.writeFileSync(path.join(dir, files[0]), raw);
    console.log('ok  tampered or truncated vault files are rejected');

    // 7. two saves of the same data never produce the same bytes
    await v.login('croc', 'correct horse battery');
    v.save(back);
    assert.strictEqual(fs.readFileSync(path.join(dir, files[0])).equals(raw), false);
    v.lock();
    console.log('ok  fresh random nonce on every save');

    // 8. a vault from CrockyPass 1.0.0 (Blowfish) opens and is converted to ChaCha20-Poly1305
    const oldFile = path.join(dir, vaultFileName('Old Timer'));
    const oldBlob = legacyVaultFile('Old Timer', 'my-old-password', sample);
    fs.writeFileSync(oldFile, oldBlob);
    const v1 = new Vault(dir);
    await assert.rejects(v1.login('old timer', 'not-my-password'), { code: 'AUTH' });
    assert.ok(fs.readFileSync(oldFile).equals(oldBlob), 'a failed sign-in must not touch the old vault');
    const migrated = await v1.login('old timer', 'my-old-password');
    assert.deepStrictEqual(migrated.keepers.map((k) => [k.name, k.username, k.password, k.notes, k.logo]), sample.keepers.map((k) => [k.name, k.username, k.password, k.notes, k.logo]));
    const newBlob = fs.readFileSync(oldFile);
    assert.strictEqual(oldBlob[4], 1);
    assert.strictEqual(newBlob[4], 2, 'file was rewritten in the new format');
    assert.strictEqual(fs.existsSync(oldFile + '.tmp'), false);
    const kept = path.join(dir, 'backup-before-1.0.1', path.basename(oldFile));
    assert.ok(fs.readFileSync(kept).equals(oldBlob), 'the original 1.0.0 file is kept as a backup');
    v1.lock();
    const again = await v1.login('Old Timer', 'my-old-password');
    assert.strictEqual(again.keepers.length, 2);
    assert.strictEqual(again.keepers[0].password, 'S3cr3t!-pässwörd');
    v1.lock();
    assert.ok(fs.readFileSync(kept).equals(oldBlob), 'the backup is never overwritten');
    console.log('ok  a Blowfish vault from 1.0.0 opens, is converted to ChaCha20-Poly1305, keeps every Keeper, and the original is backed up');

    // 9. share file: one-time copy into a brand new account
    const share = createShareFile(back);
    assert.ok(Buffer.isBuffer(share) && share.subarray(0, 4).toString() === 'CRKS');
    for (const needle of ['hunter2', 'S3cr3t', 'croc', 'keepers']) assert.strictEqual(share.includes(Buffer.from(needle)), false);
    const copy = readShareFile(share);
    assert.deepStrictEqual(copy.keepers.map((k) => k.password), back.keepers.map((k) => k.password));
    assert.strictEqual(createShareFile(back).equals(share), false, 'every share file uses a fresh key');
    assert.throws(() => readShareFile(share.subarray(0, share.length - 9)), { code: 'BADFILE' });
    for (const pos of [5, 20, 40, 50, share.length - 1]) {
      const bad = Buffer.from(share);
      bad[pos] ^= 1;
      assert.throws(() => readShareFile(bad), { code: 'BADFILE' });
    }
    assert.throws(() => readShareFile(Buffer.from('hello world')), { code: 'BADFILE' });
    assert.throws(() => readShareFile(raw), { code: 'BADFILE', message: /account vault/ });
    const v2 = new Vault(dir);
    await v2.register('second-user', 'a totally different pass', copy);
    v2.lock();
    const second = await v2.login('second-user', 'a totally different pass');
    assert.strictEqual(second.keepers.length, 2);
    assert.strictEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.crocky')).length, 3);
    console.log('ok  .crocky share file copies the data into a new, separate account; damaged files are rejected');

    // 10. Eggers, settings and the Instant PIN
    const grouped = sanitize({
      keepers: [
        { id: 'k1', name: 'In', password: 'p1', egger: 'e1' },
        { id: 'k2', name: 'Lost', password: 'p2', egger: 'nope' },
        { id: 'k3', name: 'Loose', password: 'p3' },
      ],
      eggers: [{ id: 'e1', name: 'Facebook users', color: '#8EC9F7', logo: 'javascript:alert(1)' }, { id: 'bad id!', name: 'Broken' }, 'junk'],
      settings: { autoLock: false, lockMinutes: 999, assistant: true },
    });
    assert.deepStrictEqual(grouped.eggers.map((g) => [g.id, g.name, g.color, g.logo]), [['e1', 'Facebook users', '#8ec9f7', '']]);
    assert.deepStrictEqual(grouped.keepers.map((k) => k.egger), ['e1', '', ''], 'a Keeper can only point at an Egger that exists');
    assert.deepStrictEqual(grouped.settings, { autoLock: false, lockMinutes: 40, lockOnSystemLock: true, assistant: false, pin: null }, 'Crockstar cannot be on without a PIN');
    assert.deepStrictEqual(sanitize({ keepers: [] }).settings, { autoLock: true, lockMinutes: 10, lockOnSystemLock: true, assistant: false, pin: null }, 'auto-lock is on by default');
    assert.deepStrictEqual(sanitize({}).eggers, [], 'a vault from before Eggers opens with none');

    const pin = await makePin('4827');
    assert.ok(!JSON.stringify(pin).includes('4827'));
    assert.strictEqual(await checkPin('4827', pin), true);
    assert.strictEqual(await checkPin('4828', pin), false);
    assert.strictEqual(await checkPin('48270', pin), false);
    assert.strictEqual(await checkPin('4827', null), false);
    await assert.rejects(makePin('12a4'), { code: 'INPUT' });
    assert.notDeepStrictEqual(await makePin('4827'), pin, 'every PIN hash has its own salt');

    const v3 = new Vault(dir);
    await v3.register('egg-user', 'a pass for the eggs', { ...grouped, settings: { ...grouped.settings, assistant: true, pin } });
    const reread = v3.read();
    assert.deepStrictEqual(reread.settings.pin, pin);
    assert.strictEqual(reread.settings.assistant, true);
    assert.strictEqual(reread.keepers[0].egger, 'e1');
    v3.lock();
    assert.throws(() => v3.read(), { code: 'LOCKED' });
    const eggShare = readShareFile(createShareFile(reread));
    assert.strictEqual('settings' in eggShare, false, 'a share file never carries settings or the PIN');
    assert.deepStrictEqual([eggShare.eggers.length, eggShare.keepers[0].egger], [1, 'e1']);
    console.log('ok  Eggers and settings are validated; the Instant PIN is a salted hash that never leaves the vault');

    console.log('\nALL TESTS PASSED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error('TEST FAILED:', e);
  process.exit(1);
});
