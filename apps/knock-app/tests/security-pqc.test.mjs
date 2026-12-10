import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  PQ_ALGOS,
  decodeOid,
  encodeOid,
  generatePqKeyPair,
  parsePqPublicKey,
  pqDecapsulate,
  pqEncapsulate,
  pqSign,
  pqVerify,
  readSpki,
  sizesOf,
} from "../.test-dist/src/security/pqc.js";
import { analyzeQuantumReadiness } from "../.test-dist/src/security/quantum.js";
import { parsePem } from "../.test-dist/src/security/keys.js";
import { bytesToBase64 } from "../.test-dist/src/security/encoding.js";

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const msg = new TextEncoder().encode("knock");

// -------- pqc --------

test("OIDs round-trip and match the NIST registry", () => {
  assert.deepEqual(
    Array.from(encodeOid("2.16.840.1.101.3.4.3.17")),
    [0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x11],
  );
  for (const a of PQ_ALGOS) {
    const der = encodeOid(a.oid);
    assert.equal(decodeOid(der.slice(2)), a.oid);
  }
});

test("seeded keygen is deterministic and PEM carries the right OID", () => {
  const seed = new Uint8Array(32).fill(7);
  const a = generatePqKeyPair("ML-DSA-44", seed);
  const b = generatePqKeyPair("ML-DSA-44", seed);
  assert.deepEqual(a.publicKey, b.publicKey);
  const spki = readSpki(parsePem(a.publicPem).der);
  assert.equal(spki.oid, "2.16.840.1.101.3.4.3.17");
  assert.deepEqual(spki.key, a.publicKey);
  // seed-only PKCS#8: ... 04 22 80 20 <seed>
  const pkcs8 = parsePem(a.privatePem).der;
  assert.deepEqual(Array.from(pkcs8.slice(-34, -32)), [0x80, 0x20]);
  assert.deepEqual(pkcs8.slice(-32), seed);
});

test("every KEM agrees on the shared secret", () => {
  for (const a of PQ_ALGOS.filter((x) => x.family === "kem")) {
    const k = generatePqKeyPair(a.id);
    const { cipherText, sharedSecret } = pqEncapsulate(a.id, k.publicKey);
    assert.equal(cipherText.length, sizesOf(a.id).output, a.id);
    assert.deepEqual(pqDecapsulate(a.id, cipherText, k.secretKey), sharedSecret, a.id);
  }
});

test("ML-DSA signs and rejects tampered messages", () => {
  const k = generatePqKeyPair("ML-DSA-65");
  const sig = pqSign("ML-DSA-65", msg, k.secretKey);
  assert.equal(sig.length, 3309);
  assert.ok(pqVerify("ML-DSA-65", sig, msg, k.publicKey));
  assert.ok(!pqVerify("ML-DSA-65", sig, new TextEncoder().encode("knocK"), k.publicKey));
  assert.ok(!pqVerify("ML-DSA-65", sig.slice(1), msg, k.publicKey));
});

test("public keys parse from PEM and base64, and wrong algorithms are named", () => {
  const k = generatePqKeyPair("ML-KEM-768");
  assert.deepEqual(parsePqPublicKey("ML-KEM-768", k.publicPem), k.publicKey);
  assert.deepEqual(parsePqPublicKey("ML-KEM-768", bytesToBase64(k.publicKey)), k.publicKey);
  assert.throws(() => parsePqPublicKey("ML-KEM-512", k.publicPem), /ML-KEM-768, not ML-KEM-512/);
  assert.throws(() => parsePqPublicKey("ML-KEM-768", "AAAA"), /1184 bytes/);
});

// -------- quantum readiness --------

const algs = (r) => r.findings.map((f) => `${f.status}:${f.algorithm}`);

test("ML-DSA certificate from OpenSSL is post-quantum end to end", () => {
  const r = analyzeQuantumReadiness(fixture("pq-mldsa65-cert.pem"));
  assert.deepEqual(r.errors, []);
  assert.equal(r.verdict, "ready");
  assert.ok(algs(r).includes("pq:ML-DSA-65"));
});

test("RSA certificate reports key size and both roles as vulnerable", () => {
  const r = analyzeQuantumReadiness(fixture("rsa2048-cert.pem"));
  assert.equal(r.verdict, "vulnerable");
  assert.ok(algs(r).includes("vulnerable:RSA-2048"));
  assert.ok(algs(r).includes("vulnerable:SHA-256 with RSA"));
});

test("EC certificate names the curve", () => {
  const r = analyzeQuantumReadiness(fixture("ec-p256-cert.pem"));
  assert.ok(algs(r).includes("vulnerable:EC P-256"), algs(r).join());
});

test("PQ SPKI and private keys generated here are recognised", () => {
  const k = generatePqKeyPair("ML-KEM-1024");
  const r = analyzeQuantumReadiness(k.publicPem + "\n" + k.privatePem);
  assert.equal(r.verdict, "ready");
  assert.ok(r.findings.every((f) => f.status === "pq"));
});

test("SSH keys, JWTs and JWKs", () => {
  const ed = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl alice@laptop";
  assert.ok(algs(analyzeQuantumReadiness(ed)).includes("vulnerable:Ed25519"));
  const dss = "ssh-dss AAAAB3NzaC1kc3MAAACBAP alice@laptop";
  assert.equal(analyzeQuantumReadiness(dss).findings[0].status, "broken");

  const header = Buffer.from(JSON.stringify({ alg: "ML-DSA-65", typ: "JWT" })).toString("base64url");
  const jwt = `${header}.eyJzdWIiOiIxIn0.c2ln`;
  assert.equal(analyzeQuantumReadiness(jwt).verdict, "ready");
  const rs = analyzeQuantumReadiness("eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln");
  assert.equal(rs.findings[0].severity, "medium");

  const jwks = JSON.stringify({ keys: [{ kty: "EC", crv: "P-256", kid: "a" }, { kty: "AKP", alg: "ML-DSA-44", kid: "b" }] });
  const r = analyzeQuantumReadiness(jwks);
  assert.equal(r.verdict, "partial");
});

test("TLS groups and SSH kex lists: hybrid vs harvest-now-decrypt-later", () => {
  const hybrid = analyzeQuantumReadiness("Groups = X25519MLKEM768:X25519\nCiphers TLS_AES_256_GCM_SHA384");
  assert.equal(hybrid.verdict, "partial");
  const kex = hybrid.findings.find((f) => f.algorithm === "X25519 / X448");
  assert.equal(kex.severity, "high");
  assert.ok(algs(hybrid).includes("hybrid:X25519MLKEM768"));
  assert.ok(algs(hybrid).includes("ok:AES-256"));

  const ssh = analyzeQuantumReadiness("KexAlgorithms mlkem768x25519-sha256,sntrup761x25519-sha512@openssh.com");
  assert.equal(ssh.verdict, "ready");

  const legacy = analyzeQuantumReadiness("ECDHE-RSA-AES128-GCM-SHA256 DES-CBC3-SHA");
  assert.ok(algs(legacy).includes("weakened:AES-128"));
  assert.ok(algs(legacy).includes("broken:RC4 / DES / 3DES"));
});

test("nothing recognisable is empty, not ready", () => {
  assert.equal(analyzeQuantumReadiness("hello world").verdict, "empty");
});
