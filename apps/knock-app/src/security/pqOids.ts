// Post-quantum algorithm identifiers and the DER bits needed to read them.
// No cryptography here, so the quantum-readiness audit can use it on its own.

import { children, readTlv, tlv } from "./keys.js";

export type PqAlgId =
  | "ML-KEM-512"
  | "ML-KEM-768"
  | "ML-KEM-1024"
  | "X-Wing"
  | "ML-DSA-44"
  | "ML-DSA-65"
  | "ML-DSA-87"
  | "SLH-DSA-SHAKE-128s"
  | "SLH-DSA-SHAKE-128f"
  | "SLH-DSA-SHAKE-192f"
  | "SLH-DSA-SHAKE-256f";

const NIST = "2.16.840.1.101.3.4";

export const PQ_OIDS: { id: PqAlgId; oid: string; family: "kem" | "sig" }[] = [
  { id: "ML-KEM-512", oid: `${NIST}.4.1`, family: "kem" },
  { id: "ML-KEM-768", oid: `${NIST}.4.2`, family: "kem" },
  { id: "ML-KEM-1024", oid: `${NIST}.4.3`, family: "kem" },
  { id: "X-Wing", oid: "1.3.6.1.4.1.62253.25722", family: "kem" },
  { id: "ML-DSA-44", oid: `${NIST}.3.17`, family: "sig" },
  { id: "ML-DSA-65", oid: `${NIST}.3.18`, family: "sig" },
  { id: "ML-DSA-87", oid: `${NIST}.3.19`, family: "sig" },
  { id: "SLH-DSA-SHAKE-128s", oid: `${NIST}.3.26`, family: "sig" },
  { id: "SLH-DSA-SHAKE-128f", oid: `${NIST}.3.27`, family: "sig" },
  { id: "SLH-DSA-SHAKE-192f", oid: `${NIST}.3.29`, family: "sig" },
  { id: "SLH-DSA-SHAKE-256f", oid: `${NIST}.3.31`, family: "sig" },
];

/** Recognised but not offered by the generator. */
export const OTHER_PQ_OIDS: Record<string, string> = {
  [`${NIST}.3.20`]: "SLH-DSA-SHA2-128s",
  [`${NIST}.3.21`]: "SLH-DSA-SHA2-128f",
  [`${NIST}.3.22`]: "SLH-DSA-SHA2-192s",
  [`${NIST}.3.23`]: "SLH-DSA-SHA2-192f",
  [`${NIST}.3.24`]: "SLH-DSA-SHA2-256s",
  [`${NIST}.3.25`]: "SLH-DSA-SHA2-256f",
  [`${NIST}.3.28`]: "SLH-DSA-SHAKE-192s",
  [`${NIST}.3.30`]: "SLH-DSA-SHAKE-256s",
};

/** Name and family of a post-quantum OID, or null. */
export function pqOidInfo(oid: string): { name: string; family: "kem" | "sig" } | null {
  const known = PQ_OIDS.find((a) => a.oid === oid);
  if (known) return { name: known.id, family: known.family };
  return OTHER_PQ_OIDS[oid] ? { name: OTHER_PQ_OIDS[oid], family: "sig" } : null;
}

export function encodeOid(oid: string): Uint8Array {
  const parts = oid.split(".").map(Number);
  const body: number[] = [40 * parts[0] + parts[1]];
  for (const n of parts.slice(2)) {
    const chunk = [n & 0x7f];
    let v = Math.floor(n / 128);
    while (v > 0) {
      chunk.unshift((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    body.push(...chunk);
  }
  return tlv(0x06, body);
}

export function decodeOid(content: Uint8Array): string {
  const out: number[] = [];
  let v = 0;
  for (let i = 0; i < content.length; i++) {
    v = v * 128 + (content[i] & 0x7f);
    if (!(content[i] & 0x80)) {
      if (out.length === 0) out.push(v < 80 ? Math.floor(v / 40) : 2, v < 80 ? v % 40 : v - 80);
      else out.push(v);
      v = 0;
    }
  }
  return out.join(".");
}

/** SubjectPublicKeyInfo → algorithm OID and the raw key bits. */
export function readSpki(der: Uint8Array): { oid: string; key: Uint8Array } {
  const root = readTlv(der, 0);
  const [alg, bits] = children(der, root);
  if (!alg || !bits || bits.tag !== 0x03) throw new Error("not a SubjectPublicKeyInfo");
  const oidTlv = children(der, alg)[0];
  if (!oidTlv || oidTlv.tag !== 0x06) throw new Error("not a SubjectPublicKeyInfo");
  return { oid: decodeOid(der.slice(oidTlv.start, oidTlv.end)), key: der.slice(bits.start + 1, bits.end) };
}
