// SLH-DSA (FIPS 205), SHAKE parameter sets only, so Keccak is the only primitive.
//
// Not constant-time: fine for a developer tool that makes test keys, not for
// protecting production secrets.

import { keccakF1600, shake256 } from "./keccak.js";

interface Params {
  n: number;
  h: number;
  d: number;
  hp: number; // h' = h / d
  a: number;
  k: number;
  m: number;
}

const LEN2 = 3; // checksum digits for lg_w = 4 and n ≤ 32 (FIPS 205 §5)

// ADRS types (FIPS 205 §4.2).
const WOTS_HASH = 0;
const WOTS_PK = 1;
const TREE = 2;
const FORS_TREE = 3;
const FORS_ROOTS = 4;
const WOTS_PRF = 5;
const FORS_PRF = 6;

// ---- ADRS: 32 bytes, layer | tree (12) | type | keypair | chain/height | hash/index ----

function setU32(a: Uint8Array, off: number, v: number) {
  a[off] = v >>> 24;
  a[off + 1] = (v >>> 16) & 0xff;
  a[off + 2] = (v >>> 8) & 0xff;
  a[off + 3] = v & 0xff;
}
const getU32 = (a: Uint8Array, off: number) => ((a[off] << 24) | (a[off + 1] << 16) | (a[off + 2] << 8) | a[off + 3]) >>> 0;
const setLayer = (a: Uint8Array, v: number) => setU32(a, 0, v);
function setTree(a: Uint8Array, v: bigint) {
  for (let i = 0; i < 12; i++) a[15 - i] = Number((v >> BigInt(8 * i)) & 0xffn);
}
function setTypeAndClear(a: Uint8Array, type: number) {
  setU32(a, 16, type);
  a.fill(0, 20, 32);
}
const setKeyPair = (a: Uint8Array, v: number) => setU32(a, 20, v);
const getKeyPair = (a: Uint8Array) => getU32(a, 20);
const setChain = (a: Uint8Array, v: number) => setU32(a, 24, v);
const setHeight = setChain;
const setHash = (a: Uint8Array, v: number) => setU32(a, 28, v);
const setIndex = setHash;

// ---- single-block SHAKE256 for F, H and PRF (inputs ≤ 128 bytes < rate 136) ----

const ST = new Uint32Array(50);
const SB = new Uint8Array(ST.buffer);
const BUF = new Uint8Array(136);

/** SHAKE256(BUF[0..inLen)) → out[outOff .. outOff + n). */
function oneBlock(inLen: number, out: Uint8Array, outOff: number, n: number) {
  ST.fill(0);
  SB.set(BUF.subarray(0, inLen));
  SB[inLen] ^= 0x1f;
  SB[135] ^= 0x80;
  keccakF1600(ST);
  out.set(SB.subarray(0, n), outOff);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Algorithm 4: base_2b. */
function base2b(x: Uint8Array, b: number, outLen: number): number[] {
  const out = new Array<number>(outLen);
  let i = 0;
  let bits = 0;
  let total = 0;
  for (let o = 0; o < outLen; o++) {
    while (bits < b) {
      total = ((total << 8) | x[i++]) & 0xffffff;
      bits += 8;
    }
    bits -= b;
    out[o] = (total >>> bits) & ((1 << b) - 1);
  }
  return out;
}

function toBigInt(x: Uint8Array): bigint {
  let v = 0n;
  for (const byte of x) v = (v << 8n) | BigInt(byte);
  return v;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

class Slh {
  readonly n: number;
  readonly len: number;
  readonly sigLen: number;
  private pkSeed: Uint8Array = new Uint8Array(0);
  private skSeed: Uint8Array = new Uint8Array(0);

  constructor(readonly p: Params) {
    this.n = p.n;
    this.len = 2 * p.n + LEN2;
    this.sigLen = p.n + p.k * (p.a + 1) * p.n + (p.h + p.d * this.len) * p.n;
  }

  // ---- tweakable hashes (§11.1, SHAKE) ----

  private F(adrs: Uint8Array, m: Uint8Array, out: Uint8Array, outOff = 0) {
    const n = this.n;
    BUF.set(this.pkSeed, 0);
    BUF.set(adrs, n);
    BUF.set(m.subarray(0, n), n + 32);
    oneBlock(2 * n + 32, out, outOff, n);
  }

  private H(adrs: Uint8Array, l: Uint8Array, r: Uint8Array, out: Uint8Array, outOff = 0) {
    const n = this.n;
    BUF.set(this.pkSeed, 0);
    BUF.set(adrs, n);
    BUF.set(l.subarray(0, n), n + 32);
    BUF.set(r.subarray(0, n), 2 * n + 32);
    oneBlock(3 * n + 32, out, outOff, n);
  }

  private PRF(adrs: Uint8Array): Uint8Array {
    const n = this.n;
    BUF.set(this.pkSeed, 0);
    BUF.set(adrs, n);
    BUF.set(this.skSeed, n + 32);
    const out = new Uint8Array(n);
    oneBlock(2 * n + 32, out, 0, n);
    return out;
  }

  private T(adrs: Uint8Array, data: Uint8Array): Uint8Array {
    return shake256(this.n, this.pkSeed, adrs, data);
  }

  // ---- WOTS+ (§5) ----

  /** Algorithm 5: chain. The running value stays inside BUF between steps. */
  private chain(x: Uint8Array, start: number, steps: number, adrs: Uint8Array, out: Uint8Array, outOff: number) {
    const n = this.n;
    BUF.set(this.pkSeed, 0);
    BUF.set(x.subarray(0, n), n + 32);
    for (let j = start; j < start + steps; j++) {
      setHash(adrs, j);
      BUF.set(adrs, n);
      oneBlock(2 * n + 32, BUF, n + 32, n);
    }
    out.set(BUF.subarray(n + 32, 2 * n + 32), outOff);
  }

  private digits(m: Uint8Array): number[] {
    const msg = base2b(m, 4, 2 * this.n);
    let csum = 0;
    for (const d of msg) csum += 15 - d;
    csum <<= 4; // (8 − (len2·lg_w mod 8)) mod 8
    return msg.concat(base2b(new Uint8Array([csum >>> 8, csum & 0xff]), 4, LEN2));
  }

  private wotsSkAdrs(adrs: Uint8Array): Uint8Array {
    const sk = adrs.slice();
    setTypeAndClear(sk, WOTS_PRF);
    setKeyPair(sk, getKeyPair(adrs));
    return sk;
  }

  private wotsCompress(adrs: Uint8Array, tmp: Uint8Array): Uint8Array {
    const pkAdrs = adrs.slice();
    setTypeAndClear(pkAdrs, WOTS_PK);
    setKeyPair(pkAdrs, getKeyPair(adrs));
    return this.T(pkAdrs, tmp);
  }

  /** Algorithm 6: wots_pkGen. */
  private wotsPkGen(adrs: Uint8Array): Uint8Array {
    const n = this.n;
    const skAdrs = this.wotsSkAdrs(adrs);
    const tmp = new Uint8Array(this.len * n);
    for (let i = 0; i < this.len; i++) {
      setChain(skAdrs, i);
      const sk = this.PRF(skAdrs);
      setChain(adrs, i);
      this.chain(sk, 0, 15, adrs, tmp, i * n);
    }
    return this.wotsCompress(adrs, tmp);
  }

  /** Algorithm 7: wots_sign. */
  private wotsSign(m: Uint8Array, adrs: Uint8Array): Uint8Array {
    const n = this.n;
    const msg = this.digits(m);
    const skAdrs = this.wotsSkAdrs(adrs);
    const sig = new Uint8Array(this.len * n);
    for (let i = 0; i < this.len; i++) {
      setChain(skAdrs, i);
      const sk = this.PRF(skAdrs);
      setChain(adrs, i);
      this.chain(sk, 0, msg[i], adrs, sig, i * n);
    }
    return sig;
  }

  /** Algorithm 8: wots_pkFromSig. */
  private wotsPkFromSig(sig: Uint8Array, m: Uint8Array, adrs: Uint8Array): Uint8Array {
    const n = this.n;
    const msg = this.digits(m);
    const tmp = new Uint8Array(this.len * n);
    for (let i = 0; i < this.len; i++) {
      setChain(adrs, i);
      this.chain(sig.subarray(i * n, (i + 1) * n), msg[i], 15 - msg[i], adrs, tmp, i * n);
    }
    return this.wotsCompress(adrs, tmp);
  }

  // ---- XMSS (§6) ----

  /**
   * Whole XMSS tree in one pass: the root (Algorithm 9 at height h') and the
   * authentication path of `leaf` (as Algorithm 10 builds it), without
   * recomputing shared subtrees.
   */
  private xmssTree(adrs: Uint8Array, leaf: number): { root: Uint8Array; auth: Uint8Array } {
    const n = this.n;
    const hp = this.p.hp;
    let level: Uint8Array[] = [];
    for (let i = 0; i < 1 << hp; i++) {
      setTypeAndClear(adrs, WOTS_HASH);
      setKeyPair(adrs, i);
      level.push(this.wotsPkGen(adrs));
    }
    const auth = new Uint8Array(hp * n);
    for (let z = 1; z <= hp; z++) {
      auth.set(level[((leaf >>> (z - 1)) ^ 1)], (z - 1) * n);
      setTypeAndClear(adrs, TREE);
      setHeight(adrs, z);
      const next: Uint8Array[] = [];
      for (let i = 0; i < level.length / 2; i++) {
        setIndex(adrs, i);
        const node = new Uint8Array(n);
        this.H(adrs, level[2 * i], level[2 * i + 1], node);
        next.push(node);
      }
      level = next;
    }
    return { root: level[0], auth };
  }

  /** Algorithm 10: xmss_sign, also returning the tree root. */
  private xmssSign(m: Uint8Array, idx: number, adrs: Uint8Array): { sig: Uint8Array; root: Uint8Array } {
    const { root, auth } = this.xmssTree(adrs, idx);
    setTypeAndClear(adrs, WOTS_HASH);
    setKeyPair(adrs, idx);
    return { sig: concat([this.wotsSign(m, adrs), auth]), root };
  }

  /** Algorithm 11: xmss_pkFromSig. */
  private xmssPkFromSig(idx: number, sig: Uint8Array, m: Uint8Array, adrs: Uint8Array): Uint8Array {
    const n = this.n;
    const wlen = this.len * n;
    setTypeAndClear(adrs, WOTS_HASH);
    setKeyPair(adrs, idx);
    const node = this.wotsPkFromSig(sig.subarray(0, wlen), m, adrs);
    setTypeAndClear(adrs, TREE);
    let ti = idx;
    for (let k = 0; k < this.p.hp; k++) {
      setHeight(adrs, k + 1);
      const authK = sig.subarray(wlen + k * n, wlen + (k + 1) * n);
      const even = ((idx >>> k) & 1) === 0;
      ti >>>= 1;
      setIndex(adrs, ti);
      if (even) this.H(adrs, node, authK, node);
      else this.H(adrs, authK, node, node);
    }
    return node;
  }

  // ---- hypertree (§7) ----

  /** Algorithm 12: ht_sign. */
  private htSign(m: Uint8Array, idxTree: bigint, idxLeaf: number): Uint8Array {
    const hp = this.p.hp;
    const mask = (1n << BigInt(hp)) - 1n;
    const adrs = new Uint8Array(32);
    setTree(adrs, idxTree);
    let { sig, root } = this.xmssSign(m, idxLeaf, adrs);
    const parts = [sig];
    for (let j = 1; j < this.p.d; j++) {
      idxLeaf = Number(idxTree & mask);
      idxTree >>= BigInt(hp);
      setLayer(adrs, j);
      setTree(adrs, idxTree);
      ({ sig, root } = this.xmssSign(root, idxLeaf, adrs));
      parts.push(sig);
    }
    return concat(parts);
  }

  /** Algorithm 13: ht_verify. */
  private htVerify(m: Uint8Array, sig: Uint8Array, idxTree: bigint, idxLeaf: number, pkRoot: Uint8Array): boolean {
    const hp = this.p.hp;
    const mask = (1n << BigInt(hp)) - 1n;
    const xlen = (this.len + hp) * this.n;
    const adrs = new Uint8Array(32);
    setTree(adrs, idxTree);
    let node = this.xmssPkFromSig(idxLeaf, sig.subarray(0, xlen), m, adrs);
    for (let j = 1; j < this.p.d; j++) {
      idxLeaf = Number(idxTree & mask);
      idxTree >>= BigInt(hp);
      setLayer(adrs, j);
      setTree(adrs, idxTree);
      node = this.xmssPkFromSig(idxLeaf, sig.subarray(j * xlen, (j + 1) * xlen), node, adrs);
    }
    return equalBytes(node, pkRoot);
  }

  // ---- FORS (§8) ----

  private forsRootsPk(adrs: Uint8Array, roots: Uint8Array): Uint8Array {
    const pkAdrs = adrs.slice();
    setTypeAndClear(pkAdrs, FORS_ROOTS);
    setKeyPair(pkAdrs, getKeyPair(adrs));
    return this.T(pkAdrs, roots);
  }

  /** Algorithms 14–16 (fors_skGen, fors_node, fors_sign), building each tree once; also returns PK_FORS. */
  private forsSign(md: Uint8Array, adrs: Uint8Array): { sig: Uint8Array; pk: Uint8Array } {
    const { n, a, k } = this.p;
    const indices = base2b(md, a, k);
    const sig = new Uint8Array(k * (a + 1) * n);
    const roots = new Uint8Array(k * n);
    const skAdrs = adrs.slice();
    setTypeAndClear(skAdrs, FORS_PRF);
    setKeyPair(skAdrs, getKeyPair(adrs));
    for (let i = 0; i < k; i++) {
      const base = i * (a + 1) * n;
      let level = new Uint8Array((1 << a) * n);
      for (let l = 0; l < 1 << a; l++) {
        const idx = (i << a) + l;
        setIndex(skAdrs, idx);
        const sk = this.PRF(skAdrs);
        if (l === indices[i]) sig.set(sk, base);
        setHeight(adrs, 0);
        setIndex(adrs, idx);
        this.F(adrs, sk, level, l * n);
      }
      for (let z = 1; z <= a; z++) {
        const sib = (indices[i] >>> (z - 1)) ^ 1;
        sig.set(level.subarray(sib * n, (sib + 1) * n), base + z * n);
        const count = 1 << (a - z);
        const next = new Uint8Array(count * n);
        setHeight(adrs, z);
        for (let l = 0; l < count; l++) {
          setIndex(adrs, (i << (a - z)) + l);
          this.H(adrs, level.subarray(2 * l * n), level.subarray((2 * l + 1) * n), next, l * n);
        }
        level = next;
      }
      roots.set(level, i * n);
    }
    return { sig, pk: this.forsRootsPk(adrs, roots) };
  }

  /** Algorithm 17: fors_pkFromSig. */
  private forsPkFromSig(sig: Uint8Array, md: Uint8Array, adrs: Uint8Array): Uint8Array {
    const { n, a, k } = this.p;
    const indices = base2b(md, a, k);
    const roots = new Uint8Array(k * n);
    const node = new Uint8Array(n);
    for (let i = 0; i < k; i++) {
      const base = i * (a + 1) * n;
      let ti = (i << a) + indices[i];
      setHeight(adrs, 0);
      setIndex(adrs, ti);
      this.F(adrs, sig.subarray(base, base + n), node);
      for (let j = 0; j < a; j++) {
        const auth = sig.subarray(base + (j + 1) * n, base + (j + 2) * n);
        setHeight(adrs, j + 1);
        const even = ((indices[i] >>> j) & 1) === 0;
        ti >>>= 1;
        setIndex(adrs, ti);
        if (even) this.H(adrs, node, auth, node);
        else this.H(adrs, auth, node, node);
      }
      roots.set(node, i * n);
    }
    return this.forsRootsPk(adrs, roots);
  }

  // ---- SLH-DSA (§9, §10) ----

  private setKeys(skSeed: Uint8Array, pkSeed: Uint8Array) {
    this.skSeed = skSeed;
    this.pkSeed = pkSeed;
  }

  /** Algorithm 18: slh_keygen_internal. */
  keygenInternal(skSeed: Uint8Array, skPrf: Uint8Array, pkSeed: Uint8Array) {
    this.setKeys(skSeed, pkSeed);
    const adrs = new Uint8Array(32);
    setLayer(adrs, this.p.d - 1);
    const pkRoot = this.xmssTree(adrs, 0).root;
    return {
      secretKey: concat([skSeed, skPrf, pkSeed, pkRoot]),
      publicKey: concat([pkSeed, pkRoot]),
    };
  }

  private splitDigest(digest: Uint8Array) {
    const { h, hp, k, a } = this.p;
    const mdLen = Math.ceil((k * a) / 8);
    const treeLen = Math.ceil((h - hp) / 8);
    const leafLen = Math.ceil(hp / 8);
    const md = digest.subarray(0, mdLen);
    const idxTree = toBigInt(digest.subarray(mdLen, mdLen + treeLen)) & ((1n << BigInt(h - hp)) - 1n);
    const idxLeaf = Number(toBigInt(digest.subarray(mdLen + treeLen, mdLen + treeLen + leafLen)) & ((1n << BigInt(hp)) - 1n));
    return { md, idxTree, idxLeaf };
  }

  /** Algorithm 19: slh_sign_internal. */
  signInternal(m: Uint8Array, sk: Uint8Array, optRand: Uint8Array): Uint8Array {
    const n = this.n;
    const skPrf = sk.subarray(n, 2 * n);
    const pkSeed = sk.subarray(2 * n, 3 * n);
    const pkRoot = sk.subarray(3 * n, 4 * n);
    this.setKeys(sk.subarray(0, n), pkSeed);
    const r = shake256(n, skPrf, optRand, m);
    const { md, idxTree, idxLeaf } = this.splitDigest(shake256(this.p.m, r, pkSeed, pkRoot, m));
    const adrs = new Uint8Array(32);
    setTree(adrs, idxTree);
    setTypeAndClear(adrs, FORS_TREE);
    setKeyPair(adrs, idxLeaf);
    const fors = this.forsSign(md, adrs);
    return concat([r, fors.sig, this.htSign(fors.pk, idxTree, idxLeaf)]);
  }

  /** Algorithm 20: slh_verify_internal. */
  verifyInternal(m: Uint8Array, sig: Uint8Array, pk: Uint8Array): boolean {
    const { n, k, a } = this.p;
    if (sig.length !== this.sigLen || pk.length !== 2 * n) return false;
    const pkSeed = pk.subarray(0, n);
    const pkRoot = pk.subarray(n, 2 * n);
    this.setKeys(new Uint8Array(n), pkSeed);
    const r = sig.subarray(0, n);
    const forsLen = k * (a + 1) * n;
    const { md, idxTree, idxLeaf } = this.splitDigest(shake256(this.p.m, r, pkSeed, pkRoot, m));
    const adrs = new Uint8Array(32);
    setTree(adrs, idxTree);
    setTypeAndClear(adrs, FORS_TREE);
    setKeyPair(adrs, idxLeaf);
    const pkFors = this.forsPkFromSig(sig.subarray(n, n + forsLen), md, adrs);
    return this.htVerify(pkFors, sig.subarray(n + forsLen), idxTree, idxLeaf, pkRoot);
  }
}

export interface SlhDsa {
  lengths: { seed: number; publicKey: number; secretKey: number; signature: number; signRand: number };
  keygen(seed?: Uint8Array): { secretKey: Uint8Array; publicKey: Uint8Array };
  sign(msg: Uint8Array, secretKey: Uint8Array, opts?: { context?: Uint8Array; random?: Uint8Array }): Uint8Array;
  verify(sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array, opts?: { context?: Uint8Array }): boolean;
}

/** Algorithms 22/24: M' = 0x00 || len(ctx) || ctx || M. */
function pureMessage(msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (ctx.length > 255) throw new Error("SLH-DSA context is longer than 255 bytes");
  return concat([new Uint8Array([0, ctx.length]), ctx, msg]);
}

function make(p: Params): SlhDsa {
  const s = new Slh(p);
  const n = p.n;
  return {
    lengths: { seed: 3 * n, publicKey: 2 * n, secretKey: 4 * n, signature: s.sigLen, signRand: n },
    keygen(seed) {
      const sd = seed ?? crypto.getRandomValues(new Uint8Array(3 * n));
      if (sd.length !== 3 * n) throw new Error(`SLH-DSA seed must be ${3 * n} bytes`);
      return s.keygenInternal(sd.slice(0, n), sd.slice(n, 2 * n), sd.slice(2 * n, 3 * n));
    },
    sign(msg, secretKey, opts = {}) {
      if (secretKey.length !== 4 * n) throw new Error(`SLH-DSA secret key must be ${4 * n} bytes`);
      const rnd = opts.random ?? crypto.getRandomValues(new Uint8Array(n));
      if (rnd.length !== n) throw new Error(`SLH-DSA randomness must be ${n} bytes`);
      return s.signInternal(pureMessage(msg, opts.context), secretKey, rnd);
    },
    verify(sig, msg, publicKey, opts = {}) {
      try {
        if ((opts.context?.length ?? 0) > 255) return false;
        return s.verifyInternal(pureMessage(msg, opts.context), sig, publicKey);
      } catch {
        return false;
      }
    },
  };
}

// FIPS 205 Table 2.
export const slh_dsa_shake_128s = make({ n: 16, h: 63, d: 7, hp: 9, a: 12, k: 14, m: 30 });
export const slh_dsa_shake_128f = make({ n: 16, h: 66, d: 22, hp: 3, a: 6, k: 33, m: 34 });
export const slh_dsa_shake_192f = make({ n: 24, h: 66, d: 22, hp: 3, a: 8, k: 33, m: 42 });
export const slh_dsa_shake_256f = make({ n: 32, h: 68, d: 17, hp: 4, a: 9, k: 35, m: 49 });
