// Blowfish block cipher (Bruce Schneier, 1993) - pure JavaScript.
// Electron's crypto library does not ship Blowfish, so it is implemented here
// and checked against the published test vectors (see scripts/test-crypto.js).
'use strict';
const { P: P_INIT, S: S_INIT } = require('./blowfish-tables');

const BLOCK = 8;

class Blowfish {
  /** @param {Buffer} key 4..56 bytes (32..448 bits) */
  constructor(key) {
    if (!Buffer.isBuffer(key) || key.length < 4 || key.length > 56) {
      throw new Error('Blowfish key must be 4..56 bytes');
    }
    this.P = new Uint32Array(P_INIT);
    this.S0 = new Uint32Array(S_INIT[0]);
    this.S1 = new Uint32Array(S_INIT[1]);
    this.S2 = new Uint32Array(S_INIT[2]);
    this.S3 = new Uint32Array(S_INIT[3]);
    this.out = new Uint32Array(2);

    let j = 0;
    for (let i = 0; i < 18; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) {
        w = ((w << 8) | key[j]) >>> 0;
        j = (j + 1) % key.length;
      }
      this.P[i] ^= w;
    }

    let l = 0;
    let r = 0;
    for (let i = 0; i < 18; i += 2) {
      this._enc(l, r);
      l = this.P[i] = this.out[0];
      r = this.P[i + 1] = this.out[1];
    }
    for (const box of [this.S0, this.S1, this.S2, this.S3]) {
      for (let i = 0; i < 256; i += 2) {
        this._enc(l, r);
        l = box[i] = this.out[0];
        r = box[i + 1] = this.out[1];
      }
    }
  }

  _f(x) {
    return (((this.S0[x >>> 24] + this.S1[(x >>> 16) & 0xff]) ^ this.S2[(x >>> 8) & 0xff]) + this.S3[x & 0xff]) >>> 0;
  }

  _enc(l, r) {
    const P = this.P;
    for (let i = 0; i < 16; i += 2) {
      l = (l ^ P[i]) >>> 0;
      r = (r ^ this._f(l)) >>> 0;
      r = (r ^ P[i + 1]) >>> 0;
      l = (l ^ this._f(r)) >>> 0;
    }
    this.out[0] = (r ^ P[17]) >>> 0;
    this.out[1] = (l ^ P[16]) >>> 0;
  }

  _dec(l, r) {
    const P = this.P;
    for (let i = 17; i > 1; i -= 2) {
      l = (l ^ P[i]) >>> 0;
      r = (r ^ this._f(l)) >>> 0;
      r = (r ^ P[i - 1]) >>> 0;
      l = (l ^ this._f(r)) >>> 0;
    }
    this.out[0] = (r ^ P[0]) >>> 0;
    this.out[1] = (l ^ P[1]) >>> 0;
  }

  /** Encrypt one 8-byte block (ECB, used for test vectors). */
  encryptBlock(block) {
    const o = Buffer.alloc(BLOCK);
    this._enc(block.readUInt32BE(0), block.readUInt32BE(4));
    o.writeUInt32BE(this.out[0], 0);
    o.writeUInt32BE(this.out[1], 4);
    return o;
  }

  decryptBlock(block) {
    const o = Buffer.alloc(BLOCK);
    this._dec(block.readUInt32BE(0), block.readUInt32BE(4));
    o.writeUInt32BE(this.out[0], 0);
    o.writeUInt32BE(this.out[1], 4);
    return o;
  }

  /** CBC mode with PKCS#7 padding. iv: 8 random bytes. */
  encryptCBC(plain, iv) {
    if (iv.length !== BLOCK) throw new Error('IV must be 8 bytes');
    const pad = BLOCK - (plain.length % BLOCK);
    const data = Buffer.alloc(plain.length + pad, pad);
    plain.copy(data);
    let pl = iv.readUInt32BE(0);
    let pr = iv.readUInt32BE(4);
    for (let off = 0; off < data.length; off += BLOCK) {
      this._enc((data.readUInt32BE(off) ^ pl) >>> 0, (data.readUInt32BE(off + 4) ^ pr) >>> 0);
      pl = this.out[0];
      pr = this.out[1];
      data.writeUInt32BE(pl, off);
      data.writeUInt32BE(pr, off + 4);
    }
    return data;
  }

  decryptCBC(cipher, iv) {
    if (iv.length !== BLOCK) throw new Error('IV must be 8 bytes');
    if (cipher.length === 0 || cipher.length % BLOCK !== 0) throw new Error('bad ciphertext length');
    const data = Buffer.alloc(cipher.length);
    let pl = iv.readUInt32BE(0);
    let pr = iv.readUInt32BE(4);
    for (let off = 0; off < cipher.length; off += BLOCK) {
      const cl = cipher.readUInt32BE(off);
      const cr = cipher.readUInt32BE(off + 4);
      this._dec(cl, cr);
      data.writeUInt32BE((this.out[0] ^ pl) >>> 0, off);
      data.writeUInt32BE((this.out[1] ^ pr) >>> 0, off + 4);
      pl = cl;
      pr = cr;
    }
    const pad = data[data.length - 1];
    if (pad < 1 || pad > BLOCK) throw new Error('bad padding');
    for (let i = data.length - pad; i < data.length; i++) {
      if (data[i] !== pad) throw new Error('bad padding');
    }
    const out = Buffer.from(data.subarray(0, data.length - pad));
    data.fill(0);
    return out;
  }

  /** Wipe the key schedule from memory. */
  destroy() {
    this.P.fill(0);
    this.S0.fill(0);
    this.S1.fill(0);
    this.S2.fill(0);
    this.S3.fill(0);
    this.out.fill(0);
  }
}

module.exports = { Blowfish, BLOCK };
