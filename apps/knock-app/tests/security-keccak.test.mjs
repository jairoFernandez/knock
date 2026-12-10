import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import { sha3_256, sha3_512, shake128, shake256, shake128Xof } from "../.test-dist/src/security/pq/keccak.js";

const hex = (b) => Buffer.from(b).toString("hex");
const node = (alg, data, outputLength) => createHash(alg, outputLength ? { outputLength } : undefined).update(data).digest("hex");

test("SHA3 / SHAKE match node:crypto across rate boundaries", () => {
  for (const len of [0, 1, 71, 72, 73, 135, 136, 137, 167, 168, 169, 500, 1000]) {
    const m = randomBytes(len);
    assert.equal(hex(sha3_256(m)), node("sha3-256", m), `sha3-256 len ${len}`);
    assert.equal(hex(sha3_512(m)), node("sha3-512", m), `sha3-512 len ${len}`);
    assert.equal(hex(shake128(400, m)), node("shake128", m, 400), `shake128 len ${len}`);
    assert.equal(hex(shake256(300, m)), node("shake256", m, 300), `shake256 len ${len}`);
  }
});

test("known answers", () => {
  assert.equal(hex(sha3_256(new Uint8Array())), "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a");
  assert.equal(hex(shake128(16, new Uint8Array())), "7f9c2ba4e88f827d616045507605853e");
});

test("multi-part input and incremental squeeze equal one-shot", () => {
  const a = randomBytes(100), b = randomBytes(77);
  const whole = Buffer.concat([a, b]);
  assert.equal(hex(shake256(64, a, b)), node("shake256", whole, 64));
  const x = shake128Xof(a, b);
  const parts = [x.squeeze(1), x.squeeze(167), x.squeeze(168), x.squeeze(3)];
  assert.equal(hex(Buffer.concat(parts)), node("shake128", whole, 339));
});
