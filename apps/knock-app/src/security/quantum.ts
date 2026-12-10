// Quantum-readiness audit: finds the public-key and symmetric algorithms in
// pasted keys, certificates, JWTs, JWKs, SSH keys and TLS/SSH config and says
// which ones a cryptographically relevant quantum computer would break.
//
// Shor breaks RSA, DSA, DH and every elliptic curve (ECDH, ECDSA, EdDSA).
// Grover only halves symmetric key strength, so AES-256 / SHA-256 stay fine.

import { base64ToBytes, base64UrlToBytes, fromUtf8 } from "./encoding.js";
import type { Severity } from "./jwt.js";
import { children, readTlv } from "./keys.js";
import { decodeOid, pqOidInfo, readSpki } from "./pqOids.js";

export type QuantumStatus = "pq" | "hybrid" | "vulnerable" | "weakened" | "broken" | "ok";
export type QuantumRole = "key exchange" | "signature" | "public key" | "cipher" | "hash";

export interface QuantumFinding {
  severity: Severity;
  status: QuantumStatus;
  role: QuantumRole;
  algorithm: string;
  /** Where it was found: "certificate", "SSH public key", "JWT header"… */
  source: string;
  title: string;
  detail: string;
}

const DETAIL = {
  shorKex:
    "Recorded traffic can be decrypted later once a quantum computer exists (harvest now, decrypt later). Move to a hybrid exchange: X25519MLKEM768 in TLS, mlkem768x25519-sha256 in OpenSSH.",
  shorSig:
    "A quantum computer could forge signatures with it. Not retroactive like key exchange, but long-lived roots, firmware and documents should move to ML-DSA (FIPS 204) or SLH-DSA (FIPS 205).",
  pq: "Standardised post-quantum algorithm.",
  hybrid: "Hybrid: secure as long as either the classical or the post-quantum half holds.",
  grover128:
    "Grover's algorithm halves the effective strength to ~64 bits in theory. NIST still accepts AES-128, but prefer AES-256 for data that must stay secret for decades.",
  symOk: "Symmetric primitive with ≥ 256-bit keys or output: remains secure against known quantum attacks.",
  broken: "Already broken or deprecated without any quantum computer. Replace it now.",
  draftKyber:
    "Pre-standard Kyber draft (codepoint 0x6399). Browsers removed it in favour of X25519MLKEM768 (0x11EC).",
};

const OIDS: Record<string, { name: string; kind: "rsa" | "ec" | "ed" | "dsa" | "dh" | "x" | "sig" }> = {
  "1.2.840.113549.1.1.1": { name: "RSA", kind: "rsa" },
  "1.2.840.113549.1.1.10": { name: "RSA-PSS", kind: "rsa" },
  "1.2.840.10045.2.1": { name: "EC", kind: "ec" },
  "1.3.101.112": { name: "Ed25519", kind: "ed" },
  "1.3.101.113": { name: "Ed448", kind: "ed" },
  "1.3.101.110": { name: "X25519", kind: "x" },
  "1.3.101.111": { name: "X448", kind: "x" },
  "1.2.840.10040.4.1": { name: "DSA", kind: "dsa" },
  "1.2.840.113549.1.3.1": { name: "DH", kind: "dh" },
  "1.2.840.113549.1.1.4": { name: "MD5 with RSA", kind: "sig" },
  "1.2.840.113549.1.1.5": { name: "SHA-1 with RSA", kind: "sig" },
  "1.2.840.113549.1.1.11": { name: "SHA-256 with RSA", kind: "sig" },
  "1.2.840.113549.1.1.12": { name: "SHA-384 with RSA", kind: "sig" },
  "1.2.840.113549.1.1.13": { name: "SHA-512 with RSA", kind: "sig" },
  "1.2.840.10045.4.1": { name: "ECDSA with SHA-1", kind: "sig" },
  "1.2.840.10045.4.3.2": { name: "ECDSA with SHA-256", kind: "sig" },
  "1.2.840.10045.4.3.3": { name: "ECDSA with SHA-384", kind: "sig" },
  "1.2.840.10045.4.3.4": { name: "ECDSA with SHA-512", kind: "sig" },
};

const CURVES: Record<string, string> = {
  "1.2.840.10045.3.1.7": "P-256",
  "1.3.132.0.34": "P-384",
  "1.3.132.0.35": "P-521",
  "1.3.132.0.10": "secp256k1",
};

class Collector {
  readonly items: QuantumFinding[] = [];
  private seen = new Set<string>();

  add(f: Omit<QuantumFinding, "title" | "detail"> & { title?: string; detail?: string }) {
    const key = `${f.source}|${f.role}|${f.algorithm}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.items.push({ ...f, title: f.title ?? defaultTitle(f), detail: f.detail ?? defaultDetail(f) });
  }

  classical(source: string, role: QuantumRole, algorithm: string) {
    const kex = role === "key exchange";
    this.add({ severity: kex ? "high" : "medium", status: "vulnerable", role, algorithm, source });
  }

  pq(source: string, role: QuantumRole, algorithm: string) {
    this.add({ severity: "info", status: "pq", role, algorithm, source });
  }
}

function defaultTitle(f: Pick<QuantumFinding, "status" | "algorithm" | "role">): string {
  switch (f.status) {
    case "vulnerable":
      return `${f.algorithm} (${f.role}) — broken by Shor's algorithm`;
    case "pq":
      return `${f.algorithm} (${f.role}) — post-quantum`;
    case "hybrid":
      return `${f.algorithm} (${f.role}) — hybrid post-quantum`;
    case "weakened":
      return `${f.algorithm} (${f.role}) — weakened by Grover's algorithm`;
    case "broken":
      return `${f.algorithm} (${f.role}) — insecure today`;
    case "ok":
      return `${f.algorithm} (${f.role}) — quantum-resistant`;
  }
}

function defaultDetail(f: Pick<QuantumFinding, "status" | "role">): string {
  switch (f.status) {
    case "vulnerable":
      return f.role === "key exchange" ? DETAIL.shorKex : DETAIL.shorSig;
    case "pq":
      return DETAIL.pq;
    case "hybrid":
      return DETAIL.hybrid;
    case "weakened":
      return DETAIL.grover128;
    case "broken":
      return DETAIL.broken;
    case "ok":
      return DETAIL.symOk;
  }
}

// -------- X.509 / PKCS#8 / SPKI --------

function oidAt(der: Uint8Array, seq: { start: number; end: number; tag: number }): string | null {
  if (seq.tag !== 0x30) return null;
  const first = children(der, seq as Parameters<typeof children>[1])[0];
  return first?.tag === 0x06 ? decodeOid(der.slice(first.start, first.end)) : null;
}

function describeSpki(c: Collector, spki: Uint8Array, source: string) {
  const { oid, key } = readSpki(spki);
  const pq = pqOidInfo(oid);
  if (pq) {
    c.pq(source, pq.family === "kem" ? "key exchange" : "public key", pq.name);
    return;
  }
  const known = OIDS[oid];
  if (!known) {
    c.add({ severity: "info", status: "ok", role: "public key", algorithm: `OID ${oid}`, source, title: `Unknown key algorithm (OID ${oid})`, detail: "Not recognised; check it manually." });
    return;
  }
  let name = known.name;
  if (known.kind === "rsa") {
    try {
      const seq = readTlv(key, 0);
      const n = children(key, seq)[0];
      let len = n.end - n.start;
      if (key[n.start] === 0) len -= 1;
      name = `RSA-${len * 8}`;
    } catch {
      /* keep plain RSA */
    }
  } else if (known.kind === "ec") {
    const root = readTlv(spki, 0);
    const alg = children(spki, root)[0];
    const curve = children(spki, alg)[1];
    if (curve?.tag === 0x06) name = `EC ${CURVES[decodeOid(spki.slice(curve.start, curve.end))] ?? "curve"}`;
  }
  c.classical(source, known.kind === "x" || known.kind === "dh" ? "key exchange" : "public key", name);
  if (known.kind === "rsa" && /RSA-(\d+)/.test(name) && Number(/RSA-(\d+)/.exec(name)![1]) < 2048) {
    c.add({ severity: "high", status: "broken", role: "public key", algorithm: name, source, title: `${name} — too short even classically`, detail: "RSA below 2048 bits can be factored with classical resources." });
  }
}

function describeSigAlg(c: Collector, oid: string, source: string) {
  const pq = pqOidInfo(oid);
  if (pq) return c.pq(source, "signature", pq.name);
  const known = OIDS[oid];
  const name = known?.name ?? `OID ${oid}`;
  if (/MD5|SHA-1/.test(name)) {
    c.add({ severity: "high", status: "broken", role: "signature", algorithm: name, source });
  } else {
    c.classical(source, "signature", name);
  }
}

function describeCertificate(c: Collector, der: Uint8Array) {
  const root = readTlv(der, 0);
  const [tbs, sigAlg] = children(der, root);
  const fields = children(der, tbs);
  const offset = fields[0]?.tag === 0xa0 ? 1 : 0;
  const spki = fields[offset + 5];
  if (spki) describeSpki(c, spki.full, "certificate key");
  const oid = sigAlg && oidAt(der, sigAlg);
  if (oid) describeSigAlg(c, oid, "certificate signature");
}

function describePkcs8(c: Collector, der: Uint8Array) {
  const root = readTlv(der, 0);
  const alg = children(der, root)[1];
  const oid = alg && oidAt(der, alg);
  if (!oid) throw new Error("malformed PKCS#8");
  const pq = pqOidInfo(oid);
  if (pq) return c.pq("private key", pq.family === "kem" ? "key exchange" : "public key", pq.name);
  const known = OIDS[oid];
  c.classical("private key", "public key", known?.name ?? `OID ${oid}`);
}

// -------- SSH --------

const SSH_KEY_TYPES: Record<string, { name: string; status: QuantumStatus }> = {
  "ssh-rsa": { name: "RSA", status: "vulnerable" },
  "ssh-dss": { name: "DSA", status: "broken" },
  "ssh-ed25519": { name: "Ed25519", status: "vulnerable" },
  "ssh-ed448": { name: "Ed448", status: "vulnerable" },
  "ecdsa-sha2-nistp256": { name: "ECDSA P-256", status: "vulnerable" },
  "ecdsa-sha2-nistp384": { name: "ECDSA P-384", status: "vulnerable" },
  "ecdsa-sha2-nistp521": { name: "ECDSA P-521", status: "vulnerable" },
  "sk-ssh-ed25519@openssh.com": { name: "Ed25519 (FIDO)", status: "vulnerable" },
  "sk-ecdsa-sha2-nistp256@openssh.com": { name: "ECDSA P-256 (FIDO)", status: "vulnerable" },
};

function sshStrings(blob: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let p = 0;
  while (p + 4 <= blob.length) {
    const len = ((blob[p] << 24) | (blob[p + 1] << 16) | (blob[p + 2] << 8) | blob[p + 3]) >>> 0;
    if (p + 4 + len > blob.length) break;
    out.push(blob.slice(p + 4, p + 4 + len));
    p += 4 + len;
  }
  return out;
}

function describeSshKey(c: Collector, type: string, blob: Uint8Array | null, source: string) {
  const info = SSH_KEY_TYPES[type];
  if (!info) return;
  let name = info.name;
  if (type === "ssh-rsa" && blob) {
    const [, , n] = sshStrings(blob);
    if (n) name = `RSA-${(n[0] === 0 ? n.length - 1 : n.length) * 8}`;
  }
  if (info.status === "broken") {
    c.add({ severity: "high", status: "broken", role: "public key", algorithm: name, source, detail: "DSA keys are disabled in OpenSSH 10 and rejected by GitHub/GitLab. " + DETAIL.shorSig });
  } else {
    c.classical(source, "public key", name);
  }
}

function describeOpenSshPrivate(c: Collector, der: Uint8Array) {
  const magic = "openssh-key-v1\0";
  if (fromUtf8(der.slice(0, magic.length)) !== magic) throw new Error("not an OpenSSH private key");
  // Layout after magic: cipher, kdf, kdfoptions, uint32 nkeys, then the public key.
  const rest = der.slice(magic.length);
  const strs = sshStrings(rest);
  const cipher = strs[0] ? fromUtf8(strs[0]) : "";
  let p = 0;
  for (let i = 0; i < 3; i++) p += 4 + (strs[i]?.length ?? 0);
  const keyBlob = sshStrings(rest.slice(p + 4))[0];
  const type = keyBlob ? fromUtf8(sshStrings(keyBlob)[0] ?? new Uint8Array()) : "";
  describeSshKey(c, type, keyBlob ?? null, cipher === "none" ? "OpenSSH private key (unencrypted)" : "OpenSSH private key");
}

// -------- JWT / JWK --------

const JOSE: Record<string, { name: string; status: QuantumStatus }> = {
  RS256: { name: "RSA PKCS#1 v1.5", status: "vulnerable" },
  RS384: { name: "RSA PKCS#1 v1.5", status: "vulnerable" },
  RS512: { name: "RSA PKCS#1 v1.5", status: "vulnerable" },
  PS256: { name: "RSA-PSS", status: "vulnerable" },
  PS384: { name: "RSA-PSS", status: "vulnerable" },
  PS512: { name: "RSA-PSS", status: "vulnerable" },
  ES256: { name: "ECDSA P-256", status: "vulnerable" },
  ES384: { name: "ECDSA P-384", status: "vulnerable" },
  ES512: { name: "ECDSA P-521", status: "vulnerable" },
  ES256K: { name: "ECDSA secp256k1", status: "vulnerable" },
  EdDSA: { name: "EdDSA", status: "vulnerable" },
  Ed25519: { name: "Ed25519", status: "vulnerable" },
  HS256: { name: "HMAC-SHA256", status: "ok" },
  HS384: { name: "HMAC-SHA384", status: "ok" },
  HS512: { name: "HMAC-SHA512", status: "ok" },
  "ML-DSA-44": { name: "ML-DSA-44", status: "pq" },
  "ML-DSA-65": { name: "ML-DSA-65", status: "pq" },
  "ML-DSA-87": { name: "ML-DSA-87", status: "pq" },
};

function describeJoseAlg(c: Collector, alg: string, source: string) {
  const info = JOSE[alg];
  if (!info) return;
  const algorithm = `${alg} (${info.name})`;
  if (info.status === "pq") c.pq(source, "signature", algorithm);
  else if (info.status === "ok")
    c.add({ severity: "info", status: "ok", role: "signature", algorithm, source, detail: "HMAC with a strong secret is not affected by Shor; Grover only matters for short secrets." });
  else c.classical(source, "signature", algorithm);
}

function describeJwk(c: Collector, jwk: Record<string, unknown>, source: string) {
  const kty = String(jwk.kty ?? "");
  const crv = String(jwk.crv ?? "");
  const alg = typeof jwk.alg === "string" ? jwk.alg : "";
  if (alg && JOSE[alg]?.status === "pq") return c.pq(source, "public key", alg);
  if (kty === "AKP" || /^ML-DSA/.test(alg)) return c.pq(source, "public key", alg || "AKP (post-quantum)");
  if (kty === "RSA") {
    const n = typeof jwk.n === "string" ? base64UrlToBytes(jwk.n) : null;
    return c.classical(source, "public key", n ? `RSA-${(n[0] === 0 ? n.length - 1 : n.length) * 8}` : "RSA");
  }
  if (kty === "EC") return c.classical(source, "public key", `EC ${crv}`);
  if (kty === "OKP") return c.classical(source, crv.startsWith("X") ? "key exchange" : "public key", crv || "OKP");
}

// -------- free-text names (TLS groups, SSH kex, cipher suites) --------

interface NameRule {
  re: RegExp;
  algorithm: string;
  role: QuantumRole;
  status: QuantumStatus;
  detail?: string;
}

const NAME_RULES: NameRule[] = [
  { re: /\bX25519MLKEM768\b/i, algorithm: "X25519MLKEM768", role: "key exchange", status: "hybrid" },
  { re: /\bSecP256r1MLKEM768\b/i, algorithm: "SecP256r1MLKEM768", role: "key exchange", status: "hybrid" },
  { re: /\bSecP384r1MLKEM1024\b/i, algorithm: "SecP384r1MLKEM1024", role: "key exchange", status: "hybrid" },
  { re: /\bX25519Kyber768Draft00\b/i, algorithm: "X25519Kyber768Draft00", role: "key exchange", status: "weakened", detail: DETAIL.draftKyber },
  { re: /\bmlkem768x25519-sha256\b/i, algorithm: "mlkem768x25519-sha256", role: "key exchange", status: "hybrid" },
  { re: /\bmlkem768nistp256-sha256\b/i, algorithm: "mlkem768nistp256-sha256", role: "key exchange", status: "hybrid" },
  { re: /\bmlkem1024nistp384-sha384\b/i, algorithm: "mlkem1024nistp384-sha384", role: "key exchange", status: "hybrid" },
  { re: /\bsntrup761x25519-sha512(@openssh\.com)?\b/i, algorithm: "sntrup761x25519-sha512", role: "key exchange", status: "hybrid", detail: "Hybrid with Streamlined NTRU Prime (not a NIST standard, but OpenSSH's long-standing PQ default). Prefer mlkem768x25519-sha256 on OpenSSH ≥ 9.9." },
  { re: /(?<![\w-])ML-?KEM-?(512|768|1024)(?![\w-])/i, algorithm: "ML-KEM", role: "key exchange", status: "pq" },
  { re: /(?<![\w-])ML-?DSA-?(44|65|87)(?![\w-])/i, algorithm: "ML-DSA", role: "signature", status: "pq" },
  { re: /(?<![\w-])SLH-?DSA[\w-]*/i, algorithm: "SLH-DSA", role: "signature", status: "pq" },
  { re: /\bcurve25519-sha256(@libssh\.org)?\b/i, algorithm: "curve25519-sha256", role: "key exchange", status: "vulnerable" },
  { re: /\becdh-sha2-nistp(256|384|521)\b/i, algorithm: "ecdh-sha2-nistp*", role: "key exchange", status: "vulnerable" },
  { re: /\bdiffie-hellman-group[\w-]+/i, algorithm: "diffie-hellman-group*", role: "key exchange", status: "vulnerable" },
  { re: /(?<![\w-])(x25519|x448)(?![\w-])/i, algorithm: "X25519 / X448", role: "key exchange", status: "vulnerable" },
  { re: /\b(secp256r1|secp384r1|secp521r1|prime256v1)\b/i, algorithm: "ECDHE (NIST curve)", role: "key exchange", status: "vulnerable" },
  { re: /\bffdhe\d+\b/i, algorithm: "FFDHE", role: "key exchange", status: "vulnerable" },
  { re: /\bECDHE-(RSA|ECDSA)-/i, algorithm: "ECDHE (TLS 1.2 suite)", role: "key exchange", status: "vulnerable" },
  { re: /\bTLS_RSA_WITH_|(?<![\w-])AES\d+-(GCM-)?SHA\d*(?![\w-])/i, algorithm: "RSA key transport", role: "key exchange", status: "broken", detail: "Static RSA key exchange has no forward secrecy and is removed from TLS 1.3. " + DETAIL.shorKex },
  { re: /\brsa-sha2-(256|512)\b/i, algorithm: "rsa-sha2-*", role: "signature", status: "vulnerable" },
  { re: /(?<![\w-])(RC4|3DES|DES-CBC3|DES-CBC|arcfour\w*)(?![\w])/i, algorithm: "RC4 / DES / 3DES", role: "cipher", status: "broken" },
  { re: /\b(TLS_AES_128_GCM_SHA256|aes128-(gcm@openssh\.com|ctr|cbc)|AES-?128(-GCM|-CBC|-CTR)?)\b/i, algorithm: "AES-128", role: "cipher", status: "weakened" },
  { re: /\b(TLS_AES_256_GCM_SHA384|aes256-(gcm@openssh\.com|ctr|cbc)|AES-?256(-GCM|-CBC|-CTR)?)\b/i, algorithm: "AES-256", role: "cipher", status: "ok" },
  { re: /\b(TLS_CHACHA20_POLY1305_SHA256|chacha20-poly1305(@openssh\.com)?)\b/i, algorithm: "ChaCha20-Poly1305", role: "cipher", status: "ok" },
  { re: /(?<![\w-])(MD5|SHA-?1)(?![\w-])/i, algorithm: "MD5 / SHA-1", role: "hash", status: "broken" },
];

function scanNames(c: Collector, text: string) {
  for (const rule of NAME_RULES) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const algorithm = rule.algorithm === "ML-KEM" || rule.algorithm === "ML-DSA" ? m[0].toUpperCase() : rule.algorithm;
    const severity: Severity =
      rule.status === "broken" ? "high"
      : rule.status === "vulnerable" ? (rule.role === "key exchange" ? "high" : "medium")
      : rule.status === "weakened" ? "low"
      : "info";
    c.add({ severity, status: rule.status, role: rule.role, algorithm, source: "configuration / names", detail: rule.detail });
  }
}

// -------- entry point --------

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 };

export interface QuantumReport {
  findings: QuantumFinding[];
  errors: string[];
  verdict: "ready" | "partial" | "vulnerable" | "empty";
}

export function analyzeQuantumReadiness(input: string): QuantumReport {
  const c = new Collector();
  const errors: string[] = [];
  let rest = input;

  const pemRe = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
  for (const m of input.matchAll(pemRe)) {
    rest = rest.replace(m[0], " ");
    const label = m[1];
    try {
      const der = base64ToBytes(m[2].replace(/^[A-Za-z-]+:.*$/gm, "").replace(/\s+/g, ""));
      if (label === "CERTIFICATE") describeCertificate(c, der);
      else if (label === "PUBLIC KEY") describeSpki(c, der, "public key (SPKI)");
      else if (label === "PRIVATE KEY") describePkcs8(c, der);
      else if (label === "RSA PUBLIC KEY" || label === "RSA PRIVATE KEY") c.classical("PKCS#1 key", "public key", "RSA");
      else if (label === "EC PRIVATE KEY") c.classical("SEC1 key", "public key", "EC");
      else if (label === "DSA PRIVATE KEY") c.add({ severity: "high", status: "broken", role: "public key", algorithm: "DSA", source: "DSA key" });
      else if (label === "OPENSSH PRIVATE KEY") describeOpenSshPrivate(c, der);
      else if (label === "ENCRYPTED PRIVATE KEY") errors.push("Encrypted PKCS#8 key: its algorithm is hidden until decrypted.");
      else errors.push(`Unsupported PEM block: ${label}`);
    } catch (e) {
      errors.push(`${label}: ${(e as Error).message}`);
    }
  }

  const ssh2Re = /---- BEGIN SSH2 PUBLIC KEY ----([\s\S]*?)---- END SSH2 PUBLIC KEY ----/g;
  for (const m of input.matchAll(ssh2Re)) {
    rest = rest.replace(m[0], " ");
    try {
      const blob = base64ToBytes(m[1].replace(/^[\w-]+:.*$/gm, "").replace(/\s+/g, ""));
      describeSshKey(c, fromUtf8(sshStrings(blob)[0] ?? new Uint8Array()), blob, "SSH2 public key");
    } catch (e) {
      errors.push(`SSH2 public key: ${(e as Error).message}`);
    }
  }

  const sshRe = /(?<![\w-])(ssh-rsa|ssh-dss|ssh-ed25519|ssh-ed448|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+(AAAA[A-Za-z0-9+/=]+)/g;
  for (const m of rest.matchAll(sshRe)) {
    let blob: Uint8Array | null = null;
    try {
      blob = base64ToBytes(m[2]);
    } catch {
      /* type alone is enough */
    }
    describeSshKey(c, m[1], blob, "SSH public key");
    rest = rest.replace(m[0], " ");
  }

  for (const m of rest.matchAll(/eyJ[\w-]+\.eyJ[\w-]*\.[\w-]*/g)) {
    try {
      const header = JSON.parse(fromUtf8(base64UrlToBytes(m[0].split(".")[0]))) as { alg?: string };
      if (header.alg === "none") {
        c.add({ severity: "high", status: "broken", role: "signature", algorithm: "none", source: "JWT header", title: "JWT alg none — unsigned", detail: "Anyone can forge it, quantum computer or not." });
      } else if (header.alg) describeJoseAlg(c, header.alg, "JWT header");
    } catch {
      /* not a JWT */
    }
    rest = rest.replace(m[0], " ");
  }

  const trimmed = rest.trim();
  if (trimmed.startsWith("{")) {
    try {
      const json = JSON.parse(trimmed) as Record<string, unknown>;
      const keys = Array.isArray(json.keys) ? (json.keys as Record<string, unknown>[]) : [json];
      keys.forEach((k, i) => describeJwk(c, k, keys.length > 1 ? `JWKS key ${String(k.kid ?? i + 1)}` : "JWK"));
      rest = "";
    } catch {
      /* fall back to the name scan */
    }
  }

  scanNames(c, rest);

  const findings = [...c.items].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const asym = findings.filter((f) => f.role !== "cipher" && f.role !== "hash");
  const safe = asym.filter((f) => f.status === "pq" || f.status === "hybrid");
  const verdict: QuantumReport["verdict"] =
    asym.length === 0 ? (findings.length ? "ready" : "empty")
    : safe.length === asym.length ? "ready"
    : safe.length > 0 ? "partial"
    : "vulnerable";
  return { findings, errors, verdict: findings.length === 0 ? "empty" : verdict };
}
