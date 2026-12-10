// Post-quantum algorithms (FIPS 203/204/205), implemented in ./pq/ without
// third-party code (see DECISIONS.md), plus the IETF X.509 encodings: SPKI
// public keys and the seed-only PKCS#8 private keys OpenSSL 3.5+ reads
// (RFC 9881 for ML-DSA, RFC 9935 for ML-KEM).

import { ml_kem512, ml_kem768, ml_kem1024 } from "./pq/mlkem.js";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "./pq/mldsa.js";
import {
  slh_dsa_shake_128f,
  slh_dsa_shake_128s,
  slh_dsa_shake_192f,
  slh_dsa_shake_256f,
} from "./pq/slhdsa.js";
import { xwing } from "./pq/xwing.js";
import { base64ToBytes } from "./encoding.js";
import { concat, parsePem, tlv, toPem } from "./keys.js";
import { encodeOid, PQ_OIDS, readSpki, type PqAlgId } from "./pqOids.js";

export { decodeOid, encodeOid, readSpki, type PqAlgId } from "./pqOids.js";

interface Keys {
  lengths: { seed?: number; publicKey?: number; secretKey?: number };
  keygen: (seed?: Uint8Array) => { secretKey: Uint8Array; publicKey: Uint8Array };
}
interface KemImpl extends Keys {
  lengths: Keys["lengths"] & { cipherText?: number };
  encapsulate: (publicKey: Uint8Array) => { cipherText: Uint8Array; sharedSecret: Uint8Array };
  decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => Uint8Array;
}
interface SigImpl extends Keys {
  lengths: Keys["lengths"] & { signature?: number };
  sign: (msg: Uint8Array, secretKey: Uint8Array) => Uint8Array;
  verify: (sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array) => boolean;
}

export interface PqAlgo {
  id: PqAlgId;
  family: "kem" | "sig";
  standard: string;
  /** NIST security category: 1 ≈ AES-128, 3 ≈ AES-192, 5 ≈ AES-256. */
  level: 1 | 3 | 5;
  oid: string;
  /** PKCS#8 holds just the seed (ML-KEM / ML-DSA); SLH-DSA uses the raw key, X-Wing has none. */
  seedPkcs8: boolean;
  /** Classical algorithm it is meant to replace, for comparing sizes. */
  replaces: string;
  note: string;
  kem?: KemImpl;
  sig?: SigImpl;
}

const oidOf = (id: PqAlgId) => PQ_OIDS.find((a) => a.id === id)!.oid;

export const PQ_ALGOS: PqAlgo[] = [
  {
    id: "ML-KEM-512", family: "kem", standard: "FIPS 203", level: 1, oid: oidOf("ML-KEM-512"), seedPkcs8: true,
    replaces: "X25519 / ECDH P-256", note: "Smallest ML-KEM. Fine for most uses, but TLS and CNSA 2.0 standardised on 768/1024.",
    kem: ml_kem512 as unknown as KemImpl,
  },
  {
    id: "ML-KEM-768", family: "kem", standard: "FIPS 203", level: 3, oid: oidOf("ML-KEM-768"), seedPkcs8: true,
    replaces: "X25519 / ECDH P-256", note: "The default: X25519MLKEM768 in TLS 1.3 and mlkem768x25519-sha256 in OpenSSH use it.",
    kem: ml_kem768 as unknown as KemImpl,
  },
  {
    id: "ML-KEM-1024", family: "kem", standard: "FIPS 203", level: 5, oid: oidOf("ML-KEM-1024"), seedPkcs8: true,
    replaces: "ECDH P-384", note: "Required by NSA CNSA 2.0 for national security systems.",
    kem: ml_kem1024 as unknown as KemImpl,
  },
  {
    id: "X-Wing", family: "kem", standard: "IETF draft (X25519 + ML-KEM-768)", level: 3, oid: oidOf("X-Wing"), seedPkcs8: false,
    replaces: "X25519", note: "Hybrid KEM: stays secure if either X25519 or ML-KEM holds. 32-byte private seed.",
    kem: xwing as unknown as KemImpl,
  },
  {
    id: "ML-DSA-44", family: "sig", standard: "FIPS 204", level: 1, oid: oidOf("ML-DSA-44"), seedPkcs8: true,
    replaces: "Ed25519 / ECDSA P-256", note: "Lattice signatures. Fast to sign and verify; keys and signatures are ~40× larger than Ed25519.",
    sig: ml_dsa44 as unknown as SigImpl,
  },
  {
    id: "ML-DSA-65", family: "sig", standard: "FIPS 204", level: 3, oid: oidOf("ML-DSA-65"), seedPkcs8: true,
    replaces: "ECDSA P-384 / RSA-3072", note: "The usual general-purpose choice for certificates and JWTs (JOSE alg ML-DSA-65).",
    sig: ml_dsa65 as unknown as SigImpl,
  },
  {
    id: "ML-DSA-87", family: "sig", standard: "FIPS 204", level: 5, oid: oidOf("ML-DSA-87"), seedPkcs8: true,
    replaces: "ECDSA P-521 / RSA-4096", note: "Required by CNSA 2.0 for signatures.",
    sig: ml_dsa87 as unknown as SigImpl,
  },
  {
    id: "SLH-DSA-SHAKE-128s", family: "sig", standard: "FIPS 205", level: 1, oid: oidOf("SLH-DSA-SHAKE-128s"), seedPkcs8: false,
    replaces: "RSA / ECDSA (firmware, roots)", note: "Hash-based: relies only on SHAKE256. Tiny keys, ~7.8 KB signatures, slow to sign (seconds here).",
    sig: slh_dsa_shake_128s as unknown as SigImpl,
  },
  {
    id: "SLH-DSA-SHAKE-128f", family: "sig", standard: "FIPS 205", level: 1, oid: oidOf("SLH-DSA-SHAKE-128f"), seedPkcs8: false,
    replaces: "RSA / ECDSA (firmware, roots)", note: "Hash-based, \"fast\" variant: quicker signing, ~17 KB signatures.",
    sig: slh_dsa_shake_128f as unknown as SigImpl,
  },
  {
    id: "SLH-DSA-SHAKE-192f", family: "sig", standard: "FIPS 205", level: 3, oid: oidOf("SLH-DSA-SHAKE-192f"), seedPkcs8: false,
    replaces: "RSA / ECDSA (firmware, roots)", note: "Hash-based, category 3, ~35 KB signatures.",
    sig: slh_dsa_shake_192f as unknown as SigImpl,
  },
  {
    id: "SLH-DSA-SHAKE-256f", family: "sig", standard: "FIPS 205", level: 5, oid: oidOf("SLH-DSA-SHAKE-256f"), seedPkcs8: false,
    replaces: "RSA / ECDSA (firmware, roots)", note: "Hash-based, category 5, ~49 KB signatures.",
    sig: slh_dsa_shake_256f as unknown as SigImpl,
  },
];

export function pqAlgo(id: PqAlgId): PqAlgo {
  const a = PQ_ALGOS.find((x) => x.id === id);
  if (!a) throw new Error(`unknown algorithm ${id}`);
  return a;
}

function impl(a: PqAlgo): Keys {
  return (a.kem ?? a.sig)!;
}

/** Byte sizes of the classical algorithms PQ ones replace, for the comparison table. */
export const CLASSICAL_SIZES: { name: string; publicKey: number; output: number; outputLabel: string }[] = [
  { name: "X25519", publicKey: 32, output: 32, outputLabel: "key share" },
  { name: "Ed25519", publicKey: 32, output: 64, outputLabel: "signature" },
  { name: "ECDSA P-256", publicKey: 65, output: 72, outputLabel: "signature" },
  { name: "RSA-2048", publicKey: 256, output: 256, outputLabel: "signature" },
];

// -------- DER --------

function algId(oid: string): Uint8Array {
  return tlv(0x30, encodeOid(oid)); // parameters absent for every PQ algorithm
}

export function pqPublicKeyToSpki(a: PqAlgo, publicKey: Uint8Array): Uint8Array {
  return tlv(0x30, concat(algId(a.oid), tlv(0x03, concat(new Uint8Array([0]), publicKey))));
}

export function pqSeedToPkcs8(a: PqAlgo, seed: Uint8Array): Uint8Array {
  if (!a.seedPkcs8) throw new Error(`${a.id} has no seed-only PKCS#8 form`);
  // privateKey OCTET STRING wraps the CHOICE `seed [0] IMPLICIT OCTET STRING`.
  const inner = tlv(0x80, seed);
  return tlv(0x30, concat(tlv(0x02, [0]), algId(a.oid), tlv(0x04, inner)));
}

// -------- operations --------

/** RFC 9909: SLH-DSA puts the raw 4n-byte private key straight into privateKey. */
export function pqRawToPkcs8(a: PqAlgo, secretKey: Uint8Array): Uint8Array {
  return tlv(0x30, concat(tlv(0x02, [0]), algId(a.oid), tlv(0x04, secretKey)));
}

export interface PqKeyPair {
  algo: PqAlgId;
  seed: Uint8Array;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicPem: string | null;
  privatePem: string | null;
}

export function generatePqKeyPair(id: PqAlgId, seed?: Uint8Array): PqKeyPair {
  const a = pqAlgo(id);
  const k = impl(a);
  const s = seed ?? crypto.getRandomValues(new Uint8Array(k.lengths.seed ?? 32));
  const { publicKey, secretKey } = k.keygen(s);
  return {
    algo: id,
    seed: s,
    publicKey,
    secretKey,
    publicPem: a.id === "X-Wing" ? null : toPem(pqPublicKeyToSpki(a, publicKey), "PUBLIC KEY"),
    privatePem: a.seedPkcs8
      ? toPem(pqSeedToPkcs8(a, s), "PRIVATE KEY")
      : a.id.startsWith("SLH-DSA")
        ? toPem(pqRawToPkcs8(a, secretKey), "PRIVATE KEY")
        : null,
  };
}

export function sizesOf(id: PqAlgId): { publicKey: number; secretKey: number; seed: number; output: number; outputLabel: string } {
  const a = pqAlgo(id);
  const l = impl(a).lengths as Record<string, number | undefined>;
  return {
    publicKey: l.publicKey ?? 0,
    secretKey: l.secretKey ?? 0,
    seed: l.seed ?? 0,
    output: (a.family === "kem" ? l.cipherText : l.signature) ?? 0,
    outputLabel: a.family === "kem" ? "ciphertext" : "signature",
  };
}

/**
 * Public key from user input: PEM SPKI (its OID must match), or the raw key as
 * base64 / hex. Raw keys must have the exact length.
 */
export function parsePqPublicKey(id: PqAlgId, text: string): Uint8Array {
  const a = pqAlgo(id);
  const expected = impl(a).lengths.publicKey;
  const trimmed = text.trim();
  let key: Uint8Array;
  const pem = parsePem(trimmed);
  if (pem) {
    const spki = readSpki(pem.der);
    const match = PQ_ALGOS.find((x) => x.oid === spki.oid);
    if (spki.oid !== a.oid) {
      throw new Error(`PEM key is ${match?.id ?? `OID ${spki.oid}`}, not ${a.id}`);
    }
    key = spki.key;
  } else if (/^[0-9a-fA-F\s]+$/.test(trimmed) && trimmed.replace(/\s/g, "").length === (expected ?? 0) * 2) {
    const hex = trimmed.replace(/\s/g, "");
    key = new Uint8Array(hex.length / 2);
    for (let i = 0; i < key.length; i++) key[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  } else {
    key = base64ToBytes(trimmed.replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/"));
  }
  if (expected && key.length !== expected) {
    throw new Error(`${a.id} public keys are ${expected} bytes, got ${key.length}`);
  }
  return key;
}

export function pqEncapsulate(id: PqAlgId, publicKey: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array } {
  const a = pqAlgo(id);
  if (!a.kem) throw new Error(`${id} is not a KEM`);
  return a.kem.encapsulate(publicKey);
}

export function pqDecapsulate(id: PqAlgId, cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const a = pqAlgo(id);
  if (!a.kem) throw new Error(`${id} is not a KEM`);
  return a.kem.decapsulate(cipherText, secretKey);
}

export function pqSign(id: PqAlgId, msg: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const a = pqAlgo(id);
  if (!a.sig) throw new Error(`${id} is not a signature scheme`);
  return a.sig.sign(msg, secretKey);
}

export function pqVerify(id: PqAlgId, sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array): boolean {
  const a = pqAlgo(id);
  if (!a.sig) throw new Error(`${id} is not a signature scheme`);
  try {
    return a.sig.verify(sig, msg, publicKey);
  } catch {
    return false;
  }
}
