// OpenSSH encodings for WebCrypto key pairs: the authorized_keys line, its SHA256
// fingerprint and an unencrypted "openssh-key-v1" private key.

import { base64UrlToBytes, buf, bytesToBase64, utf8 } from "./encoding.js";
import type { Jwk } from "./keys.js";

const CURVES: Record<string, string> = { "P-256": "nistp256", "P-384": "nistp384", "P-521": "nistp521" };

function u32(n: number): Uint8Array {
  return new Uint8Array([n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function str(v: Uint8Array | string): Uint8Array {
  const b = typeof v === "string" ? utf8(v) : v;
  return cat([u32(b.length), b]);
}

/** SSH mpint: unsigned big-endian, no leading zeros, plus a 0x00 when the top bit is set. */
function mpint(b: Uint8Array): Uint8Array {
  let i = 0;
  while (i < b.length && b[i] === 0) i++;
  const v = b.subarray(i);
  return str(v.length && v[0] & 0x80 ? cat([new Uint8Array([0]), v]) : v);
}

const field = (jwk: Jwk, name: string): Uint8Array => {
  const v = (jwk as unknown as Record<string, unknown>)[name];
  if (typeof v !== "string") throw new Error(`JWK is missing "${name}"`);
  return base64UrlToBytes(v);
};

function sshType(jwk: Jwk): { type: string; curve?: string } {
  if (jwk.kty === "RSA") return { type: "ssh-rsa" };
  if (jwk.kty === "OKP" && jwk.crv === "Ed25519") return { type: "ssh-ed25519" };
  const curve = jwk.kty === "EC" && jwk.crv ? CURVES[jwk.crv] : undefined;
  if (!curve) throw new Error(`No OpenSSH format for ${jwk.kty} ${jwk.crv ?? ""}`.trim());
  return { type: `ecdsa-sha2-${curve}`, curve };
}

function ecPoint(jwk: Jwk): Uint8Array {
  return cat([new Uint8Array([4]), field(jwk, "x"), field(jwk, "y")]);
}

/** Public key blob in SSH wire format (what authorized_keys base64-encodes). */
export function sshPublicBlob(jwk: Jwk): Uint8Array {
  const { type, curve } = sshType(jwk);
  if (type === "ssh-rsa") return cat([str(type), mpint(field(jwk, "e")), mpint(field(jwk, "n"))]);
  if (type === "ssh-ed25519") return cat([str(type), str(field(jwk, "x"))]);
  return cat([str(type), str(curve!), str(ecPoint(jwk))]);
}

/** One authorized_keys line: `<type> <base64 blob> [comment]`. */
export function sshPublicKey(jwk: Jwk, comment = ""): string {
  const line = `${sshType(jwk).type} ${bytesToBase64(sshPublicBlob(jwk))}`;
  return comment ? `${line} ${comment}` : line;
}

/** `SHA256:<base64 without padding>`, as `ssh-keygen -l` prints it. */
export async function sshFingerprint(jwk: Jwk): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf(sshPublicBlob(jwk))));
  return `SHA256:${bytesToBase64(d).replace(/=+$/, "")}`;
}

/** Unencrypted OpenSSH private key (`-----BEGIN OPENSSH PRIVATE KEY-----`) from a private JWK. */
export function sshPrivateKey(jwk: Jwk, comment = ""): string {
  const { type, curve } = sshType(jwk);
  let body: Uint8Array;
  if (type === "ssh-rsa") {
    body = cat([
      str(type),
      mpint(field(jwk, "n")),
      mpint(field(jwk, "e")),
      mpint(field(jwk, "d")),
      mpint(field(jwk, "qi")),
      mpint(field(jwk, "p")),
      mpint(field(jwk, "q")),
    ]);
  } else if (type === "ssh-ed25519") {
    const pk = field(jwk, "x");
    body = cat([str(type), str(pk), str(cat([field(jwk, "d"), pk]))]);
  } else {
    body = cat([str(type), str(curve!), str(ecPoint(jwk)), mpint(field(jwk, "d"))]);
  }
  const check = crypto.getRandomValues(new Uint8Array(4));
  let priv = cat([check, check, body, str(comment)]);
  const pad = (8 - (priv.length % 8)) % 8;
  priv = cat([priv, Uint8Array.from({ length: pad }, (_, i) => i + 1)]);
  const der = cat([
    utf8("openssh-key-v1\0"),
    str("none"),
    str("none"),
    str(""),
    u32(1),
    str(sshPublicBlob(jwk)),
    str(priv),
  ]);
  const lines = bytesToBase64(der).match(/.{1,70}/g) ?? [];
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join("\n")}\n-----END OPENSSH PRIVATE KEY-----\n`;
}
