// ML-DSA (FIPS 204): module-lattice signatures, pure (non-prehash) variant.
// Algorithm numbers in comments refer to FIPS 204 (August 2024).
//
// Coefficients are kept in [0, q) in Int32Arrays; products are < 2^46, so
// plain JS numbers stay exact. Not constant-time: meant for a developer tool,
// not for guarding production keys.

import { shake128Xof, shake256, shake256Xof } from "./keccak.js";

const Q = 8380417;
const N = 256;
const D = 13;
const ZETA = 1753;
const N_INV = 8347681; // 256^-1 mod q

type Poly = Int32Array;

const mod = (a: number) => {
  const r = a % Q;
  return r < 0 ? r + Q : r;
};
const mulq = (a: number, b: number) => (a * b) % Q;

/** a mod± m, in (-m/2, m/2] (FIPS 204 §2.3). */
function modPm(a: number, m: number): number {
  let r = a % m;
  if (r < 0) r += m;
  return r > m >> 1 ? r - m : r;
}

/** |a mod± q| for a coefficient in [0, q). */
const absCentered = (a: number) => (a > (Q - 1) / 2 ? Q - a : a);

function powMod(base: number, exp: number): number {
  let r = 1;
  let b = base % Q;
  while (exp > 0) {
    if (exp & 1) r = mulq(r, b);
    b = mulq(b, b);
    exp >>= 1;
  }
  return r;
}

const ZETAS = (() => {
  const z = new Int32Array(N);
  for (let k = 0; k < N; k++) {
    let rev = 0;
    for (let b = 0; b < 8; b++) rev |= ((k >> b) & 1) << (7 - b);
    z[k] = powMod(ZETA, rev);
  }
  return z;
})();

// Algorithm 41
function ntt(w: Poly): Poly {
  const a = Int32Array.from(w);
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const z = ZETAS[++m];
      for (let j = start; j < start + len; j++) {
        const t = mulq(z, a[j + len]);
        a[j + len] = mod(a[j] - t);
        a[j] = mod(a[j] + t);
      }
    }
  }
  return a;
}

// Algorithm 42
function invNtt(w: Poly): Poly {
  const a = Int32Array.from(w);
  let m = N;
  for (let len = 1; len < N; len <<= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const z = Q - ZETAS[--m];
      for (let j = start; j < start + len; j++) {
        const t = a[j];
        a[j] = mod(t + a[j + len]);
        a[j + len] = mulq(z, mod(t - a[j + len]));
      }
    }
  }
  for (let j = 0; j < N; j++) a[j] = mulq(a[j], N_INV);
  return a;
}

const pointwise = (a: Poly, b: Poly): Poly => {
  const r = new Int32Array(N);
  for (let i = 0; i < N; i++) r[i] = mulq(a[i], b[i]);
  return r;
};
const add = (a: Poly, b: Poly): Poly => {
  const r = new Int32Array(N);
  for (let i = 0; i < N; i++) r[i] = mod(a[i] + b[i]);
  return r;
};
const sub = (a: Poly, b: Poly): Poly => {
  const r = new Int32Array(N);
  for (let i = 0; i < N; i++) r[i] = mod(a[i] - b[i]);
  return r;
};
const normAtLeast = (p: Poly, bound: number) => {
  for (let i = 0; i < N; i++) if (absCentered(p[i]) >= bound) return true;
  return false;
};

// -------- bit packing (§7.1), LSB-first --------

const bitlen = (x: number) => (x === 0 ? 0 : 32 - Math.clz32(x));

/** Packs `count` values of `bits` bits each. */
function packBits(values: ArrayLike<number>, bits: number): Uint8Array {
  const out = new Uint8Array((values.length * bits) / 8);
  let acc = 0;
  let accBits = 0;
  let o = 0;
  for (let i = 0; i < values.length; i++) {
    acc |= values[i] << accBits;
    accBits += bits;
    while (accBits >= 8) {
      out[o++] = acc & 0xff;
      acc >>>= 8;
      accBits -= 8;
    }
  }
  return out;
}

function unpackBits(bytes: Uint8Array, offset: number, bits: number, count: number): Int32Array {
  const out = new Int32Array(count);
  const mask = (1 << bits) - 1;
  let acc = 0;
  let accBits = 0;
  let p = offset;
  for (let i = 0; i < count; i++) {
    while (accBits < bits) {
      acc |= bytes[p++] << accBits;
      accBits += 8;
    }
    out[i] = acc & mask;
    acc >>>= bits;
    accBits -= bits;
  }
  return out;
}

/** BitPack(w, a, b) (Algorithm 17): stores b − w_i, w given in [0, q). */
function bitPack(w: Poly, a: number, b: number): Uint8Array {
  const v = new Int32Array(N);
  for (let i = 0; i < N; i++) v[i] = b - modPm(w[i], Q);
  return packBits(v, bitlen(a + b));
}

/** BitUnpack (Algorithm 19), result mapped into [0, q). */
function bitUnpack(bytes: Uint8Array, offset: number, a: number, b: number): Poly {
  const v = unpackBits(bytes, offset, bitlen(a + b), N);
  for (let i = 0; i < N; i++) v[i] = mod(b - v[i]);
  return v;
}

// -------- parameters --------

interface Params {
  name: string;
  k: number;
  l: number;
  eta: number;
  tau: number;
  beta: number;
  gamma1: number;
  gamma2: number;
  omega: number;
  /** c̃ length in bytes (λ/4). */
  ctilde: number;
}

const P44: Params = { name: "ML-DSA-44", k: 4, l: 4, eta: 2, tau: 39, beta: 78, gamma1: 1 << 17, gamma2: (Q - 1) / 88, omega: 80, ctilde: 32 };
const P65: Params = { name: "ML-DSA-65", k: 6, l: 5, eta: 4, tau: 49, beta: 196, gamma1: 1 << 19, gamma2: (Q - 1) / 32, omega: 55, ctilde: 48 };
const P87: Params = { name: "ML-DSA-87", k: 8, l: 7, eta: 2, tau: 60, beta: 120, gamma1: 1 << 19, gamma2: (Q - 1) / 32, omega: 75, ctilde: 64 };

// -------- sampling (§7.3) --------

// Algorithm 30 with CoeffFromThreeBytes (Algorithm 14)
function rejNttPoly(seed: Uint8Array): Poly {
  const xof = shake128Xof(seed);
  const a = new Int32Array(N);
  let j = 0;
  while (j < N) {
    const buf = xof.squeeze(168);
    for (let i = 0; i + 2 < buf.length && j < N; i += 3) {
      const z = buf[i] | (buf[i + 1] << 8) | ((buf[i + 2] & 0x7f) << 16);
      if (z < Q) a[j++] = z;
    }
  }
  return a;
}

// Algorithm 31 with CoeffFromHalfByte (Algorithm 15)
function rejBoundedPoly(seed: Uint8Array, eta: number): Poly {
  const xof = shake256Xof(seed);
  const a = new Int32Array(N);
  let j = 0;
  const coeff = (b: number): number | null => {
    if (eta === 2 && b < 15) return 2 - (b % 5);
    if (eta === 4 && b < 9) return 4 - b;
    return null;
  };
  while (j < N) {
    const buf = xof.squeeze(136);
    for (let i = 0; i < buf.length && j < N; i++) {
      const z0 = coeff(buf[i] & 0x0f);
      if (z0 !== null) a[j++] = mod(z0);
      if (j >= N) break;
      const z1 = coeff(buf[i] >> 4);
      if (z1 !== null) a[j++] = mod(z1);
    }
  }
  return a;
}

// Algorithm 32: Â in the NTT domain, A[r][s].
function expandA(rho: Uint8Array, p: Params): Poly[][] {
  const A: Poly[][] = [];
  const seed = new Uint8Array(34);
  seed.set(rho);
  for (let r = 0; r < p.k; r++) {
    const row: Poly[] = [];
    for (let s = 0; s < p.l; s++) {
      seed[32] = s;
      seed[33] = r;
      row.push(rejNttPoly(seed));
    }
    A.push(row);
  }
  return A;
}

// Algorithm 33
function expandS(rhoPrime: Uint8Array, p: Params): { s1: Poly[]; s2: Poly[] } {
  const seed = new Uint8Array(66);
  seed.set(rhoPrime);
  const at = (r: number) => {
    seed[64] = r & 0xff;
    seed[65] = r >> 8;
    return rejBoundedPoly(seed, p.eta);
  };
  const s1 = Array.from({ length: p.l }, (_, r) => at(r));
  const s2 = Array.from({ length: p.k }, (_, r) => at(r + p.l));
  return { s1, s2 };
}

// Algorithm 34
function expandMask(rho2: Uint8Array, kappa: number, p: Params): Poly[] {
  const c = 1 + bitlen(p.gamma1 - 1);
  const seed = new Uint8Array(66);
  seed.set(rho2);
  const y: Poly[] = [];
  for (let r = 0; r < p.l; r++) {
    const i = kappa + r;
    seed[64] = i & 0xff;
    seed[65] = i >> 8;
    y.push(bitUnpack(shake256(32 * c, seed), 0, p.gamma1 - 1, p.gamma1));
  }
  return y;
}

// Algorithm 29
function sampleInBall(rho: Uint8Array, tau: number): Poly {
  const xof = shake256Xof(rho);
  const s = xof.squeeze(8);
  const c = new Int32Array(N);
  for (let i = N - tau; i < N; i++) {
    let j = xof.squeeze(1)[0];
    while (j > i) j = xof.squeeze(1)[0];
    c[i] = c[j];
    const bit = i + tau - N;
    c[j] = (s[bit >> 3] >> (bit & 7)) & 1 ? Q - 1 : 1;
  }
  return c;
}

// -------- rounding (§7.4) --------

// Algorithm 35
function power2Round(r: number): [number, number] {
  const r0 = modPm(r, 1 << D);
  return [(r - r0) >> D, r0];
}

// Algorithm 36, r in [0, q)
function decompose(r: number, gamma2: number): [number, number] {
  let r0 = modPm(r, 2 * gamma2);
  if (r - r0 === Q - 1) return [0, r0 - 1];
  const r1 = (r - r0) / (2 * gamma2);
  return [r1, r0];
}

const highBits = (r: number, g2: number) => decompose(r, g2)[0];

// Algorithm 40
function useHint(h: number, r: number, gamma2: number): number {
  const m = (Q - 1) / (2 * gamma2);
  const [r1, r0] = decompose(r, gamma2);
  if (h === 1) return r0 > 0 ? (r1 + 1) % m : (r1 - 1 + m) % m;
  return r1;
}

// -------- encodings (§7.2) --------

function w1Encode(w1: Poly[], p: Params): Uint8Array {
  const bits = bitlen((Q - 1) / (2 * p.gamma2) - 1);
  return concat(w1.map((w) => packBits(w, bits)));
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

function lengths(p: Params) {
  const etaBits = bitlen(2 * p.eta);
  const zBits = 1 + bitlen(p.gamma1 - 1);
  return {
    seed: 32,
    publicKey: 32 + 320 * p.k,
    secretKey: 128 + 32 * etaBits * (p.k + p.l) + 32 * D * p.k,
    signature: p.ctilde + 32 * zBits * p.l + p.omega + p.k,
    signRand: 32,
  };
}

/** Algorithm 21; null when the encoding is malformed. */
function hintUnpack(y: Uint8Array, offset: number, p: Params): Int32Array[] | null {
  const h = Array.from({ length: p.k }, () => new Int32Array(N));
  let index = 0;
  for (let i = 0; i < p.k; i++) {
    const end = y[offset + p.omega + i];
    if (end < index || end > p.omega) return null;
    const first = index;
    while (index < end) {
      if (index > first && y[offset + index - 1] >= y[offset + index]) return null;
      h[i][y[offset + index]] = 1;
      index++;
    }
  }
  for (let i = index; i < p.omega; i++) if (y[offset + i] !== 0) return null;
  return h;
}

// -------- the scheme --------

export interface MlDsa {
  lengths: ReturnType<typeof lengths>;
  keygen: (seed?: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array };
  sign: (msg: Uint8Array, secretKey: Uint8Array, opts?: { context?: Uint8Array; random?: Uint8Array }) => Uint8Array;
  verify: (sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array, opts?: { context?: Uint8Array }) => boolean;
}

/** M' = 0 || |ctx| || ctx || M (Algorithms 2 and 3). */
function formatMessage(msg: Uint8Array, context: Uint8Array = new Uint8Array()): Uint8Array {
  if (context.length > 255) throw new Error("ML-DSA context must be at most 255 bytes");
  return concat([new Uint8Array([0, context.length]), context, msg]);
}

function create(p: Params): MlDsa {
  const len = lengths(p);
  const etaBits = bitlen(2 * p.eta);
  const zBits = 1 + bitlen(p.gamma1 - 1);

  // Algorithm 6
  function keygen(seed?: Uint8Array) {
    const xi = seed ?? crypto.getRandomValues(new Uint8Array(32));
    if (xi.length !== 32) throw new Error("ML-DSA seed must be 32 bytes");
    const h = shake256(128, xi, new Uint8Array([p.k, p.l]));
    const rho = h.slice(0, 32);
    const rhoPrime = h.slice(32, 96);
    const K = h.slice(96, 128);
    const A = expandA(rho, p);
    const { s1, s2 } = expandS(rhoPrime, p);
    const s1Hat = s1.map(ntt);
    const t1: Poly[] = [];
    const t0: Poly[] = [];
    for (let r = 0; r < p.k; r++) {
      let acc: Poly = new Int32Array(N);
      for (let s = 0; s < p.l; s++) acc = add(acc, pointwise(A[r][s], s1Hat[s]));
      const t = add(invNtt(acc), s2[r]);
      const hi = new Int32Array(N);
      const lo = new Int32Array(N);
      for (let i = 0; i < N; i++) {
        const [a1, a0] = power2Round(t[i]);
        hi[i] = a1;
        lo[i] = mod(a0);
      }
      t1.push(hi);
      t0.push(lo);
    }
    const publicKey = concat([rho, ...t1.map((t) => packBits(t, 10))]);
    const tr = shake256(64, publicKey);
    const secretKey = concat([
      rho,
      K,
      tr,
      ...s1.map((s) => bitPack(s, p.eta, p.eta)),
      ...s2.map((s) => bitPack(s, p.eta, p.eta)),
      ...t0.map((t) => bitPack(t, (1 << (D - 1)) - 1, 1 << (D - 1))),
    ]);
    return { publicKey, secretKey };
  }

  // Algorithm 7
  function signInternal(sk: Uint8Array, mPrime: Uint8Array, rnd: Uint8Array): Uint8Array {
    if (sk.length !== len.secretKey) throw new Error(`${p.name} secret keys are ${len.secretKey} bytes`);
    const rho = sk.slice(0, 32);
    const K = sk.slice(32, 64);
    const tr = sk.slice(64, 128);
    let o = 128;
    const s1Hat: Poly[] = [];
    for (let i = 0; i < p.l; i++, o += 32 * etaBits) s1Hat.push(ntt(bitUnpack(sk, o, p.eta, p.eta)));
    const s2Hat: Poly[] = [];
    for (let i = 0; i < p.k; i++, o += 32 * etaBits) s2Hat.push(ntt(bitUnpack(sk, o, p.eta, p.eta)));
    const t0Hat: Poly[] = [];
    for (let i = 0; i < p.k; i++, o += 32 * D) t0Hat.push(ntt(bitUnpack(sk, o, (1 << (D - 1)) - 1, 1 << (D - 1))));

    const A = expandA(rho, p);
    const mu = shake256(64, tr, mPrime);
    const rho2 = shake256(64, K, rnd, mu);

    for (let kappa = 0; kappa < 1 << 16; kappa += p.l) {
      const y = expandMask(rho2, kappa, p);
      const yHat = y.map(ntt);
      const w: Poly[] = [];
      for (let r = 0; r < p.k; r++) {
        let acc: Poly = new Int32Array(N);
        for (let s = 0; s < p.l; s++) acc = add(acc, pointwise(A[r][s], yHat[s]));
        w.push(invNtt(acc));
      }
      const w1 = w.map((wr) => wr.map((c) => highBits(c, p.gamma2)) as Poly);
      const cTilde = shake256(p.ctilde, mu, w1Encode(w1, p));
      const cHat = ntt(sampleInBall(cTilde, p.tau));

      const z = y.map((yr, i) => add(yr, invNtt(pointwise(cHat, s1Hat[i]))));
      if (z.some((zr) => normAtLeast(zr, p.gamma1 - p.beta))) continue;

      const wMinusCs2 = w.map((wr, i) => sub(wr, invNtt(pointwise(cHat, s2Hat[i]))));
      let reject = false;
      for (const r of wMinusCs2) {
        for (let i = 0; i < N && !reject; i++) {
          if (Math.abs(decompose(r[i], p.gamma2)[1]) >= p.gamma2 - p.beta) reject = true;
        }
      }
      if (reject) continue;

      const ct0 = t0Hat.map((t) => invNtt(pointwise(cHat, t)));
      if (ct0.some((c) => normAtLeast(c, p.gamma2))) continue;

      // MakeHint(−ct0, w − cs2 + ct0) (Algorithm 39)
      const hints: number[][] = [];
      let ones = 0;
      for (let r = 0; r < p.k; r++) {
        const row: number[] = [];
        for (let i = 0; i < N; i++) {
          const rr = mod(wMinusCs2[r][i] + ct0[r][i]);
          const v = wMinusCs2[r][i];
          if (highBits(rr, p.gamma2) !== highBits(v, p.gamma2)) row.push(i);
        }
        ones += row.length;
        hints.push(row);
      }
      if (ones > p.omega) continue;

      // sigEncode (Algorithm 26) with HintBitPack (Algorithm 20)
      const hintBytes = new Uint8Array(p.omega + p.k);
      let idx = 0;
      hints.forEach((row, r) => {
        for (const j of row) hintBytes[idx++] = j;
        hintBytes[p.omega + r] = idx;
      });
      return concat([cTilde, ...z.map((zr) => bitPack(zr, p.gamma1 - 1, p.gamma1)), hintBytes]);
    }
    throw new Error(`${p.name}: signing did not converge`);
  }

  // Algorithm 8
  function verifyInternal(pk: Uint8Array, mPrime: Uint8Array, sig: Uint8Array): boolean {
    if (pk.length !== len.publicKey || sig.length !== len.signature) return false;
    const rho = pk.slice(0, 32);
    const t1 = Array.from({ length: p.k }, (_, i) => unpackBits(pk, 32 + 320 * i, 10, N));
    const cTilde = sig.slice(0, p.ctilde);
    const z = Array.from({ length: p.l }, (_, i) => bitUnpack(sig, p.ctilde + 32 * zBits * i, p.gamma1 - 1, p.gamma1));
    const h = hintUnpack(sig, p.ctilde + 32 * zBits * p.l, p);
    if (!h) return false;
    if (z.some((zr) => normAtLeast(zr, p.gamma1 - p.beta))) return false;

    const A = expandA(rho, p);
    const tr = shake256(64, pk);
    const mu = shake256(64, tr, mPrime);
    const cHat = ntt(sampleInBall(cTilde, p.tau));
    const zHat = z.map(ntt);
    const w1: Poly[] = [];
    for (let r = 0; r < p.k; r++) {
      let acc: Poly = new Int32Array(N);
      for (let s = 0; s < p.l; s++) acc = add(acc, pointwise(A[r][s], zHat[s]));
      const t1Scaled = t1[r].map((c) => c << D) as Poly;
      const wApprox = invNtt(sub(acc, pointwise(cHat, ntt(t1Scaled))));
      const row = new Int32Array(N);
      for (let i = 0; i < N; i++) row[i] = useHint(h[r][i], wApprox[i], p.gamma2);
      w1.push(row);
    }
    const expected = shake256(p.ctilde, mu, w1Encode(w1, p));
    let diff = 0;
    for (let i = 0; i < p.ctilde; i++) diff |= expected[i] ^ cTilde[i];
    return diff === 0;
  }

  return {
    lengths: len,
    keygen,
    sign(msg, secretKey, opts = {}) {
      const rnd = opts.random ?? crypto.getRandomValues(new Uint8Array(32));
      if (rnd.length !== 32) throw new Error("ML-DSA signing randomness must be 32 bytes");
      return signInternal(secretKey, formatMessage(msg, opts.context), rnd);
    },
    verify(sig, msg, publicKey, opts = {}) {
      try {
        return verifyInternal(publicKey, formatMessage(msg, opts.context), sig);
      } catch {
        return false;
      }
    },
  };
}

export const ml_dsa44 = create(P44);
export const ml_dsa65 = create(P65);
export const ml_dsa87 = create(P87);
