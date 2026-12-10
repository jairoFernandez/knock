import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import * as slh from "../.test-dist/src/security/pq/slhdsa.js";

// Keys and deterministic signatures produced by OpenSSL 3.6 (see generatedWith).
const fx = JSON.parse(readFileSync(new URL("./fixtures/pq/slhdsa-openssl.json", import.meta.url), "utf8"));
const enc = (s) => new TextEncoder().encode(s);
const fromHex = (h) => new Uint8Array(Buffer.from(h, "hex"));
const hex = (b) => Buffer.from(b).toString("hex");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const msg = enc(fx.message);
const context = enc(fx.context);

const SIZES = {
  slh_dsa_shake_128s: [32, 64, 7856],
  slh_dsa_shake_128f: [32, 64, 17088],
  slh_dsa_shake_192f: [48, 96, 35664],
  slh_dsa_shake_256f: [64, 128, 49856],
};

test("parameter sizes match FIPS 205 Table 2", () => {
  for (const [name, [pk, sk, sig]] of Object.entries(SIZES)) {
    const { lengths } = slh[name];
    assert.deepEqual([lengths.publicKey, lengths.secretKey, lengths.signature], [pk, sk, sig], name);
  }
});

test("keygen from seed matches OpenSSL public key and raw PKCS#8 private key", () => {
  for (const s of fx.sets) {
    const { publicKey, secretKey } = slh[s.name].keygen(fromHex(s.seed));
    assert.equal(hex(publicKey), s.publicKey, s.name);
    // RFC 9909: the PKCS#8 privateKey OCTET STRING holds the raw 4n-byte key.
    assert.ok(s.pkcs8.endsWith(hex(secretKey)), s.name);
  }
});

test("deterministic signatures equal OpenSSL's byte for byte and verify (fast sets)", () => {
  for (const s of fx.sets.filter((x) => x.name !== "slh_dsa_shake_128s")) {
    const impl = slh[s.name];
    const { publicKey, secretKey } = impl.keygen(fromHex(s.seed));
    // Deterministic variant: opt_rand = PK.seed.
    const sig = impl.sign(msg, secretKey, { context, random: publicKey.slice(0, impl.lengths.signRand) });
    assert.equal(sig.length, s.signatureLength, s.name);
    assert.equal(sha256(sig), s.deterministicSignatureSha256, s.name);
    assert.ok(impl.verify(sig, msg, publicKey, { context }), s.name);
  }
});

test("SLH-DSA-SHAKE-128s: one deterministic signature matches OpenSSL", () => {
  const s = fx.sets.find((x) => x.name === "slh_dsa_shake_128s");
  const impl = slh.slh_dsa_shake_128s;
  const { publicKey, secretKey } = impl.keygen(fromHex(s.seed));
  const sig = impl.sign(msg, secretKey, { context, random: publicKey.slice(0, 16) });
  assert.equal(sha256(sig), s.deterministicSignatureSha256);
  assert.ok(impl.verify(sig, msg, publicKey, { context }));
});

test("hedged signing differs per call but verifies; tampering is rejected", () => {
  const impl = slh.slh_dsa_shake_128f;
  const { publicKey, secretKey } = impl.keygen();
  const a = impl.sign(msg, secretKey);
  const b = impl.sign(msg, secretKey);
  assert.notEqual(hex(a), hex(b));
  assert.ok(impl.verify(a, msg, publicKey));
  assert.ok(impl.verify(b, msg, publicKey));

  assert.ok(!impl.verify(a, enc("knock fixturE"), publicKey), "other message");
  assert.ok(!impl.verify(a, msg, publicKey, { context }), "context mismatch");
  for (const at of [0, 100, 5000, a.length - 1]) {
    const bad = a.slice();
    bad[at] ^= 1;
    assert.ok(!impl.verify(bad, msg, publicKey), `flipped byte ${at}`);
  }
  const otherPk = publicKey.slice();
  otherPk[20] ^= 1;
  assert.ok(!impl.verify(a, msg, otherPk), "other public key");
});

test("verify never throws on malformed input", () => {
  const impl = slh.slh_dsa_shake_128f;
  const { publicKey } = impl.keygen();
  assert.equal(impl.verify(new Uint8Array(10), msg, publicKey), false);
  assert.equal(impl.verify(new Uint8Array(impl.lengths.signature), msg, new Uint8Array(5)), false);
  assert.equal(impl.verify(new Uint8Array(impl.lengths.signature), msg, publicKey, { context: new Uint8Array(256) }), false);
  assert.throws(() => impl.keygen(new Uint8Array(10)), /48 bytes/);
});
