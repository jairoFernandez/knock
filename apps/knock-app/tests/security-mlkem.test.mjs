import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { ml_kem512, ml_kem768, ml_kem1024 } from "../.test-dist/src/security/pq/mlkem.js";
import { x25519, x25519Base } from "../.test-dist/src/security/pq/x25519.js";
import { xwing } from "../.test-dist/src/security/pq/xwing.js";

const KEMS = { ml_kem512, ml_kem768, ml_kem1024 };
// ML-KEM entries come from OpenSSL 3.6; X-Wing entries are the official test vectors of
// draft-connolly-cfrg-xwing-kem-11 (Appendix C), since OpenSSL has no X-Wing.
const FX = JSON.parse(readFileSync(new URL("./fixtures/pq/mlkem.json", import.meta.url), "utf8"));

const hex = (b) => Buffer.from(b).toString("hex");
const bytes = (h) => new Uint8Array(Buffer.from(h, "hex"));
const sha = (b) => createHash("sha256").update(b).digest("hex");

test("ML-KEM sizes match FIPS 203", () => {
  assert.deepEqual(
    Object.values(KEMS).map((k) => [k.lengths.publicKey, k.lengths.secretKey, k.lengths.cipherText]),
    [[800, 1632, 768], [1184, 2400, 1088], [1568, 3168, 1568]],
  );
});

test("ML-KEM interoperates with OpenSSL", () => {
  for (const f of FX.mlkem) {
    const kem = KEMS[f.alg];
    const { publicKey, secretKey } = kem.keygen(bytes(f.seed));
    assert.equal(sha(publicKey), f.publicKeySha256, `${f.alg}: public key from seed`);
    assert.equal(hex(kem.decapsulate(bytes(f.opensslCipherText), secretKey)), f.opensslSharedSecret, `${f.alg}: decapsulate OpenSSL ciphertext`);
    const enc = kem.encapsulate(publicKey, bytes(f.m));
    assert.equal(sha(enc.cipherText), f.cipherTextSha256, `${f.alg}: ciphertext`);
    assert.equal(hex(enc.sharedSecret), f.sharedSecret, `${f.alg}: OpenSSL decapsulates ours`);
  }
});

test("ML-KEM implicit rejection and input checks", () => {
  const { publicKey, secretKey } = ml_kem768.keygen();
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey);
  assert.deepEqual(ml_kem768.decapsulate(cipherText, secretKey), sharedSecret);

  const tampered = Uint8Array.from(cipherText);
  tampered[0] ^= 1;
  const rejected = ml_kem768.decapsulate(tampered, secretKey);
  assert.notDeepEqual(rejected, sharedSecret);
  assert.deepEqual(ml_kem768.decapsulate(tampered, secretKey), rejected, "rejection is deterministic");

  const badPk = Uint8Array.from(publicKey);
  badPk[0] = 0xff;
  badPk[1] |= 0x0f; // first coefficient = 4095 ≥ q
  assert.throws(() => ml_kem768.encapsulate(badPk), /modulus check/);
  assert.throws(() => ml_kem768.encapsulate(publicKey.slice(1)), /1184 bytes/);

  const badSk = Uint8Array.from(secretKey);
  badSk[1152 + 10] ^= 1; // inside the embedded ek, so H(ek) no longer matches
  assert.throws(() => ml_kem768.decapsulate(cipherText, badSk), /hash check/);
  assert.throws(() => ml_kem768.decapsulate(cipherText.slice(1), secretKey), /1088 bytes/);
});

test("X25519 matches RFC 7748 section 5.2 and 6.1", () => {
  assert.equal(
    hex(x25519(
      bytes("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"),
      bytes("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"),
    )),
    "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552",
  );
  const alice = bytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
  const bob = bytes("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
  assert.equal(hex(x25519Base(alice)), "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
  assert.equal(hex(x25519(alice, x25519Base(bob))), "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
});

test("X-Wing matches the draft's test vectors and round-trips", () => {
  for (const f of FX.xwing) {
    const { publicKey, secretKey } = xwing.keygen(bytes(f.seed));
    assert.equal(sha(publicKey), f.publicKeySha256);
    const enc = xwing.encapsulate(publicKey, bytes(f.eseed));
    assert.equal(sha(enc.cipherText), f.cipherTextSha256);
    assert.equal(hex(enc.sharedSecret), f.sharedSecret);
    assert.equal(hex(xwing.decapsulate(enc.cipherText, secretKey)), f.sharedSecret);
  }
  assert.deepEqual([xwing.lengths.publicKey, xwing.lengths.cipherText, xwing.lengths.secretKey], [1216, 1120, 32]);
});
