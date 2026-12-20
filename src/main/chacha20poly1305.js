// ChaCha20-Poly1305 authenticated encryption (RFC 8439) - pure JavaScript.
// Electron's crypto library does not ship ChaCha20, so it is implemented here and
// checked against the RFC test vectors and against Node's native implementation
// (see scripts/test-crypto.js).
'use strict';
const crypto = require('crypto');

const KEY_LEN = 32;
const NONCE_LEN = 12;
const TAG_LEN = 16;

function rotl(v, n) {
  return (v << n) | (v >>> (32 - n));
}

/** One 64-byte ChaCha20 block written into `out` (a Uint32Array(16)). */
function block(state, out) {
  let x0 = state[0], x1 = state[1], x2 = state[2], x3 = state[3];
  let x4 = state[4], x5 = state[5], x6 = state[6], x7 = state[7];
  let x8 = state[8], x9 = state[9], x10 = state[10], x11 = state[11];
  let x12 = state[12], x13 = state[13], x14 = state[14], x15 = state[15];

  for (let i = 0; i < 10; i++) {
    // column rounds
    x0 = (x0 + x4) | 0; x12 = rotl(x12 ^ x0, 16); x8 = (x8 + x12) | 0; x4 = rotl(x4 ^ x8, 12);
    x0 = (x0 + x4) | 0; x12 = rotl(x12 ^ x0, 8); x8 = (x8 + x12) | 0; x4 = rotl(x4 ^ x8, 7);
    x1 = (x1 + x5) | 0; x13 = rotl(x13 ^ x1, 16); x9 = (x9 + x13) | 0; x5 = rotl(x5 ^ x9, 12);
    x1 = (x1 + x5) | 0; x13 = rotl(x13 ^ x1, 8); x9 = (x9 + x13) | 0; x5 = rotl(x5 ^ x9, 7);
    x2 = (x2 + x6) | 0; x14 = rotl(x14 ^ x2, 16); x10 = (x10 + x14) | 0; x6 = rotl(x6 ^ x10, 12);
    x2 = (x2 + x6) | 0; x14 = rotl(x14 ^ x2, 8); x10 = (x10 + x14) | 0; x6 = rotl(x6 ^ x10, 7);
    x3 = (x3 + x7) | 0; x15 = rotl(x15 ^ x3, 16); x11 = (x11 + x15) | 0; x7 = rotl(x7 ^ x11, 12);
    x3 = (x3 + x7) | 0; x15 = rotl(x15 ^ x3, 8); x11 = (x11 + x15) | 0; x7 = rotl(x7 ^ x11, 7);
    // diagonal rounds
    x0 = (x0 + x5) | 0; x15 = rotl(x15 ^ x0, 16); x10 = (x10 + x15) | 0; x5 = rotl(x5 ^ x10, 12);
    x0 = (x0 + x5) | 0; x15 = rotl(x15 ^ x0, 8); x10 = (x10 + x15) | 0; x5 = rotl(x5 ^ x10, 7);
    x1 = (x1 + x6) | 0; x12 = rotl(x12 ^ x1, 16); x11 = (x11 + x12) | 0; x6 = rotl(x6 ^ x11, 12);
    x1 = (x1 + x6) | 0; x12 = rotl(x12 ^ x1, 8); x11 = (x11 + x12) | 0; x6 = rotl(x6 ^ x11, 7);
    x2 = (x2 + x7) | 0; x13 = rotl(x13 ^ x2, 16); x8 = (x8 + x13) | 0; x7 = rotl(x7 ^ x8, 12);
    x2 = (x2 + x7) | 0; x13 = rotl(x13 ^ x2, 8); x8 = (x8 + x13) | 0; x7 = rotl(x7 ^ x8, 7);
    x3 = (x3 + x4) | 0; x14 = rotl(x14 ^ x3, 16); x9 = (x9 + x14) | 0; x4 = rotl(x4 ^ x9, 12);
    x3 = (x3 + x4) | 0; x14 = rotl(x14 ^ x3, 8); x9 = (x9 + x14) | 0; x4 = rotl(x4 ^ x9, 7);
  }

  out[0] = x0 + state[0]; out[1] = x1 + state[1]; out[2] = x2 + state[2]; out[3] = x3 + state[3];
  out[4] = x4 + state[4]; out[5] = x5 + state[5]; out[6] = x6 + state[6]; out[7] = x7 + state[7];
  out[8] = x8 + state[8]; out[9] = x9 + state[9]; out[10] = x10 + state[10]; out[11] = x11 + state[11];
  out[12] = x12 + state[12]; out[13] = x13 + state[13]; out[14] = x14 + state[14]; out[15] = x15 + state[15];
}

function initState(key, nonce, counter) {
  const s = new Uint32Array(16);
  s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574; // "expand 32-byte k"
  for (let i = 0; i < 8; i++) s[4 + i] = key.readUInt32LE(i * 4);
  s[12] = counter;
  for (let i = 0; i < 3; i++) s[13 + i] = nonce.readUInt32LE(i * 4);
  return s;
}

/** XOR `data` with the ChaCha20 keystream starting at block `counter`. */
function chacha20(key, nonce, counter, data) {
  if (data.length > 0xffffffff * 64) throw new Error('message too long');
  const state = initState(key, nonce, counter);
  const words = new Uint32Array(16);
  const stream = Buffer.alloc(64);
  const out = Buffer.alloc(data.length);
  for (let off = 0; off < data.length; off += 64) {
    block(state, words);
    for (let i = 0; i < 16; i++) stream.writeUInt32LE(words[i], i * 4);
    state[12] = (state[12] + 1) >>> 0;
    const n = Math.min(64, data.length - off);
    for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ stream[i];
  }
  state.fill(0);
  words.fill(0);
  stream.fill(0);
  return out;
}

const P1305 = (1n << 130n) - 5n;
const R_CLAMP = 0x0ffffffc0ffffffc0ffffffc0fffffffn;
const MASK128 = (1n << 128n) - 1n;

/** Poly1305 one-time authenticator over a list of buffers (each zero-padded to 16 bytes, as the AEAD needs). */
function poly1305(otk, parts) {
  const r = (otk.readBigUInt64LE(0) | (otk.readBigUInt64LE(8) << 64n)) & R_CLAMP;
  const s = otk.readBigUInt64LE(16) | (otk.readBigUInt64LE(24) << 64n);
  const hibit = 1n << 128n;
  let acc = 0n;
  for (const part of parts) {
    const full = part.length - (part.length % 16);
    for (let off = 0; off < full; off += 16) {
      const n = part.readBigUInt64LE(off) | (part.readBigUInt64LE(off + 8) << 64n) | hibit;
      acc = ((acc + n) * r) % P1305;
    }
    if (full < part.length) {
      // In the AEAD construction every part is padded with zeros to a 16-byte boundary.
      const last = Buffer.alloc(16);
      part.copy(last, 0, full);
      const n = last.readBigUInt64LE(0) | (last.readBigUInt64LE(8) << 64n) | hibit;
      acc = ((acc + n) * r) % P1305;
    }
  }
  const tag = (acc + s) & MASK128;
  const out = Buffer.alloc(TAG_LEN);
  out.writeBigUInt64LE(tag & 0xffffffffffffffffn, 0);
  out.writeBigUInt64LE(tag >> 64n, 8);
  return out;
}

function computeTag(key, nonce, aad, ct) {
  const otk = chacha20(key, nonce, 0, Buffer.alloc(32));
  const lengths = Buffer.alloc(16);
  lengths.writeBigUInt64LE(BigInt(aad.length), 0);
  lengths.writeBigUInt64LE(BigInt(ct.length), 8);
  const tag = poly1305(otk, [aad, ct, lengths]);
  otk.fill(0);
  return tag;
}

function check(key, nonce) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_LEN) throw new Error('key must be 32 bytes');
  if (!Buffer.isBuffer(nonce) || nonce.length !== NONCE_LEN) throw new Error('nonce must be 12 bytes');
}

/** Returns ciphertext || 16-byte tag. `aad` is authenticated but not encrypted. */
function encrypt(key, nonce, plaintext, aad = Buffer.alloc(0)) {
  check(key, nonce);
  const ct = chacha20(key, nonce, 1, plaintext);
  return Buffer.concat([ct, computeTag(key, nonce, aad, ct)]);
}

/** Takes ciphertext || tag. Throws if anything (data, aad, nonce or key) is wrong. */
function decrypt(key, nonce, sealed, aad = Buffer.alloc(0)) {
  check(key, nonce);
  if (!Buffer.isBuffer(sealed) || sealed.length < TAG_LEN) throw new Error('authentication failed');
  const ct = sealed.subarray(0, sealed.length - TAG_LEN);
  const tag = sealed.subarray(sealed.length - TAG_LEN);
  if (!crypto.timingSafeEqual(tag, computeTag(key, nonce, aad, ct))) throw new Error('authentication failed');
  return chacha20(key, nonce, 1, ct);
}

module.exports = { encrypt, decrypt, KEY_LEN, NONCE_LEN, TAG_LEN };
