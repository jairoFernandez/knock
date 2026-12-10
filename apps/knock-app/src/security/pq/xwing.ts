// X-Wing hybrid KEM (draft-connolly-cfrg-xwing-kem): ML-KEM-768 + X25519.
// The private key is a 32-byte seed; it is expanded with SHAKE256 on every use.

import { sha3_256, shake256 } from "./keccak.js";
import { ml_kem768, type MlKem } from "./mlkem.js";
import { x25519, x25519Base } from "./x25519.js";

// The draft's XWingLabel, ASCII `\.//^\`.
const LABEL = new Uint8Array([0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c]);

const PK_M = 1184;
const CT_M = 1088;

function expand(seed: Uint8Array) {
  if (seed.length !== 32) throw new Error("X-Wing private key must be a 32-byte seed");
  const e = shake256(96, seed);
  const { publicKey: pkM, secretKey: skM } = ml_kem768.keygen(e.subarray(0, 64));
  const skX = e.slice(64, 96);
  return { pkM, skM, skX, pkX: x25519Base(skX) };
}

function combine(ssM: Uint8Array, ssX: Uint8Array, ctX: Uint8Array, pkX: Uint8Array): Uint8Array {
  return sha3_256(ssM, ssX, ctX, pkX, LABEL);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

export const xwing: MlKem = {
  lengths: { seed: 32, publicKey: PK_M + 32, secretKey: 32, cipherText: CT_M + 32, msg: 32, msgRand: 64 },

  keygen(seed = crypto.getRandomValues(new Uint8Array(32))) {
    const { pkM, pkX } = expand(seed);
    return { publicKey: concat(pkM, pkX), secretKey: Uint8Array.from(seed) };
  },

  /** `eseed` = 32 bytes of ML-KEM randomness || 32-byte ephemeral X25519 key. */
  encapsulate(publicKey, eseed = crypto.getRandomValues(new Uint8Array(64))) {
    if (publicKey.length !== PK_M + 32) throw new Error(`X-Wing public key must be ${PK_M + 32} bytes, got ${publicKey.length}`);
    if (eseed.length !== 64) throw new Error("X-Wing encapsulation randomness must be 64 bytes");
    const pkM = publicKey.subarray(0, PK_M);
    const pkX = publicKey.subarray(PK_M);
    const ekX = eseed.subarray(32);
    const ctX = x25519Base(ekX);
    const ssX = x25519(ekX, pkX);
    const { cipherText: ctM, sharedSecret: ssM } = ml_kem768.encapsulate(pkM, eseed.subarray(0, 32));
    return { cipherText: concat(ctM, ctX), sharedSecret: combine(ssM, ssX, ctX, pkX) };
  },

  decapsulate(cipherText, secretKey) {
    if (cipherText.length !== CT_M + 32) throw new Error(`X-Wing ciphertext must be ${CT_M + 32} bytes, got ${cipherText.length}`);
    const { skM, skX, pkX } = expand(secretKey);
    const ctX = cipherText.subarray(CT_M);
    const ssM = ml_kem768.decapsulate(cipherText.subarray(0, CT_M), skM);
    return combine(ssM, x25519(skX, ctX), ctX, pkX);
  },
};
