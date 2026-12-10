// ML-KEM (FIPS 203), written from the standard. Algorithm numbers in comments
// refer to FIPS 203. Not constant-time: meant for a developer tool, not for
// protecting long-lived production secrets.

import { sha3_256, sha3_512, shake128Xof, shake256 } from "./keccak.js";

const N = 256;
const Q = 3329;
const ZETA = 17;
const N_INV = 3303; // 128^-1 mod q

type Poly = Int32Array;

const mod = (a: number) => {
  const r = a % Q;
  return r < 0 ? r + Q : r;
};

function powMod(b: number, e: number): number {
  let r = 1;
  b = mod(b);
  while (e > 0) {
    if (e & 1) r = (r * b) % Q;
    b = (b * b) % Q;
    e >>= 1;
  }
  return r;
}

const bitRev7 = (i: number) => {
  let r = 0;
  for (let b = 0; b < 7; b++) r |= ((i >> b) & 1) << (6 - b);
  return r;
};

const ZETAS = Int32Array.from({ length: 128 }, (_, i) => powMod(ZETA, bitRev7(i)));
const GAMMAS = Int32Array.from({ length: 128 }, (_, i) => powMod(ZETA, 2 * bitRev7(i) + 1));

// Algorithm 9
function ntt(f: Poly): Poly {
  const a = Int32Array.from(f);
  let i = 1;
  for (let len = 128; len >= 2; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const z = ZETAS[i++];
      for (let j = start; j < start + len; j++) {
        const t = (z * a[j + len]) % Q;
        a[j + len] = mod(a[j] - t);
        a[j] = (a[j] + t) % Q;
      }
    }
  }
  return a;
}

// Algorithm 10
function nttInv(f: Poly): Poly {
  const a = Int32Array.from(f);
  let i = 127;
  for (let len = 2; len <= 128; len <<= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const z = ZETAS[i--];
      for (let j = start; j < start + len; j++) {
        const t = a[j];
        a[j] = (t + a[j + len]) % Q;
        a[j + len] = (z * mod(a[j + len] - t)) % Q;
      }
    }
  }
  for (let j = 0; j < N; j++) a[j] = (a[j] * N_INV) % Q;
  return a;
}

// Algorithms 11 and 12
function multiplyNtts(f: Poly, g: Poly): Poly {
  const h = new Int32Array(N);
  for (let i = 0; i < 128; i++) {
    const a0 = f[2 * i], a1 = f[2 * i + 1], b0 = g[2 * i], b1 = g[2 * i + 1];
    h[2 * i] = (a0 * b0 + ((a1 * b1) % Q) * GAMMAS[i]) % Q;
    h[2 * i + 1] = (a0 * b1 + a1 * b0) % Q;
  }
  return h;
}

function add(f: Poly, g: Poly): Poly {
  const h = new Int32Array(N);
  for (let i = 0; i < N; i++) h[i] = (f[i] + g[i]) % Q;
  return h;
}

function sub(f: Poly, g: Poly): Poly {
  const h = new Int32Array(N);
  for (let i = 0; i < N; i++) h[i] = mod(f[i] - g[i]);
  return h;
}

// Algorithm 5: d-bit little-endian packing of 256 coefficients.
function byteEncode(f: Poly, d: number): Uint8Array {
  const out = new Uint8Array(32 * d);
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < N; i++) {
    acc |= f[i] << bits;
    bits += d;
    while (bits >= 8) {
      out[o++] = acc & 0xff;
      acc >>>= 8;
      bits -= 8;
    }
  }
  return out;
}

// Algorithm 6. For d = 12 the result is reduced mod q, as the standard says.
function byteDecode(b: Uint8Array, d: number): Poly {
  const f = new Int32Array(N);
  const mask = (1 << d) - 1;
  let acc = 0;
  let bits = 0;
  let p = 0;
  for (let i = 0; i < N; i++) {
    while (bits < d) {
      acc |= b[p++] << bits;
      bits += 8;
    }
    f[i] = acc & mask;
    acc >>>= d;
    bits -= d;
  }
  if (d === 12) for (let i = 0; i < N; i++) f[i] %= Q;
  return f;
}

// Compress_d / Decompress_d (section 4.2.1), rounding half up; q is odd so there are no ties.
function compress(f: Poly, d: number): Poly {
  const g = new Int32Array(N);
  const mask = (1 << d) - 1;
  for (let i = 0; i < N; i++) g[i] = Math.floor((f[i] * (1 << d) + (Q >> 1)) / Q) & mask;
  return g;
}

function decompress(f: Poly, d: number): Poly {
  const g = new Int32Array(N);
  for (let i = 0; i < N; i++) g[i] = Math.floor((f[i] * Q + (1 << (d - 1))) / (1 << d));
  return g;
}

// Algorithm 7
function sampleNtt(rho: Uint8Array, j: number, i: number): Poly {
  const xof = shake128Xof(rho, new Uint8Array([j, i]));
  const a = new Int32Array(N);
  let n = 0;
  while (n < N) {
    const c = xof.squeeze(168);
    for (let p = 0; p + 3 <= c.length && n < N; p += 3) {
      const d1 = c[p] | ((c[p + 1] & 0x0f) << 8);
      const d2 = (c[p + 1] >> 4) | (c[p + 2] << 4);
      if (d1 < Q) a[n++] = d1;
      if (d2 < Q && n < N) a[n++] = d2;
    }
  }
  return a;
}

// Algorithm 8, fed by PRF_eta(s, b) = SHAKE256(s || b, 64·eta).
function samplePolyCbd(seed: Uint8Array, nonce: number, eta: number): Poly {
  const b = shake256(64 * eta, seed, new Uint8Array([nonce]));
  const bit = (k: number) => (b[k >> 3] >> (k & 7)) & 1;
  const f = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    let x = 0;
    let y = 0;
    for (let j = 0; j < eta; j++) {
      x += bit(2 * i * eta + j);
      y += bit(2 * i * eta + eta + j);
    }
    f[i] = mod(x - y);
  }
  return f;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

interface Params {
  k: number;
  eta1: number;
  eta2: number;
  du: number;
  dv: number;
}

export interface MlKem {
  lengths: { seed: number; publicKey: number; secretKey: number; cipherText: number; msg: number; msgRand: number };
  keygen: (seed?: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array };
  encapsulate: (publicKey: Uint8Array, m?: Uint8Array) => { cipherText: Uint8Array; sharedSecret: Uint8Array };
  decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => Uint8Array;
}

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

function makeMlKem({ k, eta1, eta2, du, dv }: Params): MlKem {
  const ekLen = 384 * k + 32;
  const dkLen = 768 * k + 96;
  const ctLen = 32 * (du * k + dv);

  const matrix = (rho: Uint8Array) =>
    Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => sampleNtt(rho, j, i)));

  // Algorithm 13
  function pkeKeyGen(d: Uint8Array) {
    const g = sha3_512(d, new Uint8Array([k]));
    const rho = g.slice(0, 32);
    const sigma = g.slice(32);
    const A = matrix(rho);
    let nonce = 0;
    const s = Array.from({ length: k }, () => ntt(samplePolyCbd(sigma, nonce++, eta1)));
    const e = Array.from({ length: k }, () => ntt(samplePolyCbd(sigma, nonce++, eta1)));
    const t = A.map((row, i) => row.reduce((acc, a, j) => add(acc, multiplyNtts(a, s[j])), e[i]));
    return {
      ek: concat(...t.map((p) => byteEncode(p, 12)), rho),
      dk: concat(...s.map((p) => byteEncode(p, 12))),
    };
  }

  // Algorithm 14
  function pkeEncrypt(ek: Uint8Array, m: Uint8Array, r: Uint8Array): Uint8Array {
    const t = Array.from({ length: k }, (_, i) => byteDecode(ek.subarray(384 * i, 384 * (i + 1)), 12));
    const A = matrix(ek.subarray(384 * k));
    let nonce = 0;
    const y = Array.from({ length: k }, () => ntt(samplePolyCbd(r, nonce++, eta1)));
    const e1 = Array.from({ length: k }, () => samplePolyCbd(r, nonce++, eta2));
    const e2 = samplePolyCbd(r, nonce, eta2);
    const u = Array.from({ length: k }, (_, i) => {
      let acc: Poly = new Int32Array(N);
      for (let j = 0; j < k; j++) acc = add(acc, multiplyNtts(A[j][i], y[j]));
      return add(nttInv(acc), e1[i]);
    });
    const mu = decompress(byteDecode(m, 1), 1);
    let tv: Poly = new Int32Array(N);
    for (let j = 0; j < k; j++) tv = add(tv, multiplyNtts(t[j], y[j]));
    const v = add(add(nttInv(tv), e2), mu);
    return concat(...u.map((p) => byteEncode(compress(p, du), du)), byteEncode(compress(v, dv), dv));
  }

  // Algorithm 15
  function pkeDecrypt(dk: Uint8Array, c: Uint8Array): Uint8Array {
    const uLen = 32 * du;
    const u = Array.from({ length: k }, (_, i) => decompress(byteDecode(c.subarray(uLen * i, uLen * (i + 1)), du), du));
    const v = decompress(byteDecode(c.subarray(uLen * k), dv), dv);
    let su: Poly = new Int32Array(N);
    for (let i = 0; i < k; i++) {
      su = add(su, multiplyNtts(byteDecode(dk.subarray(384 * i, 384 * (i + 1)), 12), ntt(u[i])));
    }
    return byteEncode(compress(sub(v, nttInv(su)), 1), 1);
  }

  // Section 7.2 encapsulation key check: every coefficient must already be < q.
  function checkEk(ek: Uint8Array) {
    if (ek.length !== ekLen) throw new Error(`ML-KEM public key must be ${ekLen} bytes, got ${ek.length}`);
    for (let i = 0; i < k; i++) {
      const chunk = ek.subarray(384 * i, 384 * (i + 1));
      if (!equalBytes(byteEncode(byteDecode(chunk, 12), 12), chunk)) {
        throw new Error("ML-KEM public key failed the modulus check");
      }
    }
  }

  return {
    lengths: { seed: 64, publicKey: ekLen, secretKey: dkLen, cipherText: ctLen, msg: 32, msgRand: 32 },

    // Algorithms 16 / 19: seed = d || z.
    keygen(seed = randomBytes(64)) {
      if (seed.length !== 64) throw new Error("ML-KEM seed must be 64 bytes (d || z)");
      const { ek, dk } = pkeKeyGen(seed.subarray(0, 32));
      return { publicKey: ek, secretKey: concat(dk, ek, sha3_256(ek), seed.slice(32)) };
    },

    // Algorithms 17 / 20
    encapsulate(publicKey, m = randomBytes(32)) {
      checkEk(publicKey);
      if (m.length !== 32) throw new Error("ML-KEM encapsulation randomness must be 32 bytes");
      const g = sha3_512(m, sha3_256(publicKey));
      return { sharedSecret: g.slice(0, 32), cipherText: pkeEncrypt(publicKey, m, g.slice(32)) };
    },

    // Algorithms 18 / 21, with implicit rejection.
    decapsulate(cipherText, secretKey) {
      if (cipherText.length !== ctLen) throw new Error(`ML-KEM ciphertext must be ${ctLen} bytes, got ${cipherText.length}`);
      if (secretKey.length !== dkLen) throw new Error(`ML-KEM private key must be ${dkLen} bytes, got ${secretKey.length}`);
      const dkPke = secretKey.subarray(0, 384 * k);
      const ek = secretKey.subarray(384 * k, 768 * k + 32);
      const h = secretKey.subarray(768 * k + 32, 768 * k + 64);
      const z = secretKey.subarray(768 * k + 64);
      if (!equalBytes(sha3_256(ek), h)) throw new Error("ML-KEM private key failed the hash check");
      const m = pkeDecrypt(dkPke, cipherText);
      const g = sha3_512(m, h);
      const rejected = shake256(32, z, cipherText);
      return equalBytes(pkeEncrypt(ek, m, g.slice(32)), cipherText) ? g.slice(0, 32) : rejected;
    },
  };
}

export const ml_kem512 = makeMlKem({ k: 2, eta1: 3, eta2: 2, du: 10, dv: 4 });
export const ml_kem768 = makeMlKem({ k: 3, eta1: 2, eta2: 2, du: 10, dv: 4 });
export const ml_kem1024 = makeMlKem({ k: 4, eta1: 2, eta2: 2, du: 11, dv: 5 });
