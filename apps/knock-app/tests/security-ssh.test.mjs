import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { generateKeyPair } from "../.test-dist/src/security/keys.js";
import { sshFingerprint, sshPrivateKey, sshPublicKey } from "../.test-dist/src/security/ssh.js";

// Reads the SSH wire strings of a blob.
function fields(b) {
  const out = [];
  for (let o = 0; o < b.length; ) {
    const n = b.readUInt32BE(o);
    out.push(b.subarray(o + 4, o + 4 + n));
    o += 4 + n;
  }
  return out;
}

const KINDS = {
  "RSA-2048": "ssh-rsa",
  "P-256": "ecdsa-sha2-nistp256",
  "P-384": "ecdsa-sha2-nistp384",
  "P-521": "ecdsa-sha2-nistp521",
  Ed25519: "ssh-ed25519",
};

test("RFC 8037 Ed25519 key gives the expected authorized_keys line", () => {
  const jwk = { kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" };
  assert.equal(sshPublicKey(jwk, "knock"), "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINdamAGCsQq31Uv+08lkBzoO4XLz2qYjJa8CGmj3B1Ea knock");
});

for (const [kind, type] of Object.entries(KINDS)) {
  test(`${kind} key pair exports OpenSSH public and private keys`, async () => {
    const p = await generateKeyPair(kind);
    const line = sshPublicKey(p.publicJwk);
    const [t, b64] = line.split(" ");
    assert.equal(t, type);
    const blob = Buffer.from(b64, "base64");
    assert.equal(fields(blob)[0].toString(), type);
    assert.equal(await sshFingerprint(p.publicJwk), "SHA256:" + createHash("sha256").update(blob).digest("base64").replace(/=+$/, ""));

    const pem = sshPrivateKey(p.privateJwk, "c");
    assert.match(pem, /^-----BEGIN OPENSSH PRIVATE KEY-----\n[\s\S]+\n-----END OPENSSH PRIVATE KEY-----\n$/);
    const der = Buffer.from(pem.split("\n").slice(1, -2).join(""), "base64");
    const magic = Buffer.from("openssh-key-v1\0");
    assert.ok(der.subarray(0, magic.length).equals(magic));
    const [cipher, kdf, , count, pub, priv] = parsePrivate(der.subarray(magic.length));
    assert.equal(count, 1);
    assert.equal(cipher.toString(), "none");
    assert.equal(kdf.toString(), "none");
    assert.ok(pub.equals(blob));
    assert.equal(priv.length % 8, 0);
    assert.ok(priv.subarray(0, 4).equals(priv.subarray(4, 8)), "check ints match");
  });
}

// ciphername, kdfname, kdfoptions, uint32 count, public blob, private section
function parsePrivate(b) {
  const out = [];
  let o = 0;
  const s = () => {
    const n = b.readUInt32BE(o);
    const v = b.subarray(o + 4, o + 4 + n);
    o += 4 + n;
    return v;
  };
  out.push(s(), s(), s());
  out.push(b.readUInt32BE(o));
  o += 4;
  out.push(s(), s());
  return out;
}
