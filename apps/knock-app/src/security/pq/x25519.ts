// X25519 (RFC 7748 section 5) with BigInt. Not constant-time: BigInt
// arithmetic leaks timing, which is acceptable for a local developer tool
// but not for a server holding long-lived keys.

const P = (1n << 255n) - 19n;
const A24 = 121665n;

const modP = (a: bigint) => {
  const r = a % P;
  return r < 0n ? r + P : r;
};

function powP(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = modP(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

function decodeLE(b: Uint8Array): bigint {
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
  return n;
}

function encodeLE(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

function decodeScalar(k: Uint8Array): bigint {
  const c = Uint8Array.from(k);
  c[0] &= 248;
  c[31] &= 127;
  c[31] |= 64;
  return decodeLE(c);
}

/** Scalar multiplication on the Montgomery ladder; returns the u-coordinate. */
export function x25519(scalar: Uint8Array, u: Uint8Array): Uint8Array {
  if (scalar.length !== 32 || u.length !== 32) throw new Error("X25519 inputs must be 32 bytes");
  const k = decodeScalar(scalar);
  const uc = Uint8Array.from(u);
  uc[31] &= 127; // RFC 7748: mask the most significant bit of u
  const x1 = modP(decodeLE(uc));
  let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n;
  let swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const kt = (k >> t) & 1n;
    swap ^= kt;
    if (swap) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = kt;
    const A = modP(x2 + z2);
    const AA = (A * A) % P;
    const B = modP(x2 - z2);
    const BB = (B * B) % P;
    const E = modP(AA - BB);
    const C = modP(x3 + z3);
    const D = modP(x3 - z3);
    const DA = (D * A) % P;
    const CB = (C * B) % P;
    x3 = modP((DA + CB) ** 2n);
    z3 = (x1 * modP((DA - CB) ** 2n)) % P;
    x2 = (AA * BB) % P;
    z2 = (E * modP(AA + A24 * E)) % P;
  }
  if (swap) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }
  return encodeLE((x2 * powP(z2, P - 2n)) % P);
}

const BASE = (() => {
  const b = new Uint8Array(32);
  b[0] = 9;
  return b;
})();

export const x25519Base = (scalar: Uint8Array) => x25519(scalar, BASE);
