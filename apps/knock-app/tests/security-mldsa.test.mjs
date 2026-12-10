import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { ml_dsa44, ml_dsa65, ml_dsa87 } from "../.test-dist/src/security/pq/mldsa.js";

// Generated with OpenSSL 3.6: `genpkey -algorithm ML-DSA-* -pkeyopt hexseed:…`,
// `pkeyutl -sign -rawin -pkeyopt deterministic:1 [-pkeyopt context-string:knock-ctx]`.
// Signatures made by this implementation were also checked with `pkeyutl -verify`.
const fx = JSON.parse(readFileSync(new URL("./fixtures/pq/mldsa-openssl.json", import.meta.url), "utf8"));
const ALGS = { "ML-DSA-44": ml_dsa44, "ML-DSA-65": ml_dsa65, "ML-DSA-87": ml_dsa87 };
const sha = (b) => createHash("sha256").update(b).digest("hex");
const enc = (s) => new TextEncoder().encode(s);
const msg = enc(fx.message);
const ctx = enc(fx.context);
const zero = new Uint8Array(32);

test("sizes match FIPS 204", () => {
  assert.deepEqual([ml_dsa44, ml_dsa65, ml_dsa87].map((a) => [a.lengths.publicKey, a.lengths.secretKey, a.lengths.signature]), [
    [1312, 2560, 2420],
    [1952, 4032, 3309],
    [2592, 4896, 4627],
  ]);
});

test("keys from a seed equal OpenSSL's", () => {
  for (const c of fx.cases) {
    const { publicKey, secretKey } = ALGS[c.alg].keygen(Buffer.from(c.seed, "hex"));
    assert.equal(sha(publicKey), c.publicKeySha256, c.alg);
    assert.equal(sha(secretKey), c.secretKeySha256, c.alg);
  }
});

test("deterministic signatures are byte-identical to OpenSSL's", () => {
  for (const c of fx.cases) {
    const alg = ALGS[c.alg];
    const { secretKey } = alg.keygen(Buffer.from(c.seed, "hex"));
    assert.equal(sha(alg.sign(msg, secretKey, { random: zero })), c.deterministicSigSha256, c.alg);
    assert.equal(sha(alg.sign(msg, secretKey, { random: zero, context: ctx })), c.deterministicCtxSigSha256, c.alg);
  }
});

test("verifies an OpenSSL hedged signature with context, and rejects tampering", () => {
  const c = fx.cases.find((x) => x.opensslHedgedCtxSig);
  const alg = ALGS[c.alg];
  const { publicKey } = alg.keygen(Buffer.from(c.seed, "hex"));
  const sig = Buffer.from(c.opensslHedgedCtxSig, "base64");
  assert.ok(alg.verify(sig, msg, publicKey, { context: ctx }));
  assert.ok(!alg.verify(sig, msg, publicKey), "wrong (empty) context");
  assert.ok(!alg.verify(sig, enc(fx.message + "!"), publicKey, { context: ctx }), "tampered message");
  const flipped = Uint8Array.from(sig);
  flipped[100] ^= 1;
  assert.ok(!alg.verify(flipped, msg, publicKey, { context: ctx }), "tampered signature");
});

test("hedged round trip and malformed input return false", () => {
  for (const alg of [ml_dsa44, ml_dsa65, ml_dsa87]) {
    const { publicKey, secretKey } = alg.keygen();
    const a = alg.sign(msg, secretKey);
    const b = alg.sign(msg, secretKey);
    assert.notDeepEqual(a, b, "hedged signatures differ");
    assert.ok(alg.verify(a, msg, publicKey));
    assert.ok(!alg.verify(a.slice(1), msg, publicKey), "short signature");
    assert.ok(!alg.verify(a, msg, publicKey.slice(1)), "short public key");
    const badHint = Uint8Array.from(a);
    badHint[badHint.length - 1] = 255; // hint count > ω
    assert.ok(!alg.verify(badHint, msg, publicKey), "bad hint encoding");
    assert.ok(!alg.verify(a, msg, publicKey, { context: new Uint8Array(256) }), "oversized context");
  }
  assert.throws(() => ml_dsa44.sign(msg, ml_dsa44.keygen().secretKey, { context: new Uint8Array(256) }), /255 bytes/);
});
