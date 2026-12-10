//! `{{ssh.*}}` tokens: OpenSSH public keys for fixtures and validation tests.
//!
//! Ed25519 and ECDSA keys are real points derived from a random private key
//! (which is thrown away). RSA moduli are random odd numbers of the right
//! size: they parse everywhere but nobody holds a matching private key, and
//! generating real RSA keys would make `count: 500` take minutes.

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use rand::rngs::StdRng;
use rand::Rng;

const COMMENT_USERS: &[&str] = &["alice", "bob", "deploy", "ci", "root", "dev", "ops", "git"];
const COMMENT_HOSTS: &[&str] = &[
    "laptop",
    "build-01",
    "bastion",
    "workstation",
    "runner",
    "mac",
];

/// Kinds `ssh.invalid` picks from; `ssh.invalid(kind)` asks for one.
pub const INVALID_KINDS: &[&str] = &[
    "dss",
    "typo",
    "no_prefix",
    "private",
    "pem",
    "ssh2",
    "truncated",
    "mismatch",
    "bad_base64",
    "line_break",
    "empty_blob",
];

pub fn token(method: &str, arg: &str, rng: &mut StdRng) -> Option<String> {
    let arg = arg.trim();
    match method {
        "" | "key" => Some(match rng.gen_range(0..3) {
            0 => ed25519_line(rng),
            1 => rsa_line(2048, rng),
            _ => ecdsa_line(rng),
        }),
        "ed25519" => Some(ed25519_line(rng)),
        "rsa" => {
            let bits = match arg.parse::<usize>().unwrap_or(2048) {
                b @ (1024 | 2048 | 3072 | 4096) => b,
                _ => 2048,
            };
            Some(rsa_line(bits, rng))
        }
        "ecdsa" => Some(ecdsa_line(rng)),
        "fingerprint" => {
            let digest: [u8; 32] = rng.gen();
            Some(format!("SHA256:{}", STANDARD_NO_PAD.encode(digest)))
        }
        "invalid" => {
            let kind = if arg.is_empty() {
                INVALID_KINDS[rng.gen_range(0..INVALID_KINDS.len())]
            } else {
                INVALID_KINDS.iter().copied().find(|k| *k == arg)?
            };
            Some(invalid(kind, rng))
        }
        _ => None,
    }
}

fn comment(rng: &mut StdRng) -> String {
    let user = COMMENT_USERS[rng.gen_range(0..COMMENT_USERS.len())];
    let host = COMMENT_HOSTS[rng.gen_range(0..COMMENT_HOSTS.len())];
    format!("{user}@{host}")
}

/// SSH wire `string`: u32 big-endian length + bytes.
fn put_string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

/// SSH wire `mpint`: positive, so a leading 0x00 when the high bit is set.
fn put_mpint(out: &mut Vec<u8>, bytes: &[u8]) {
    if bytes.first().is_some_and(|b| b & 0x80 != 0) {
        let mut padded = Vec::with_capacity(bytes.len() + 1);
        padded.push(0);
        padded.extend_from_slice(bytes);
        put_string(out, &padded);
    } else {
        put_string(out, bytes);
    }
}

fn ed25519_blob(rng: &mut StdRng) -> Vec<u8> {
    let seed: [u8; 32] = rng.gen();
    let public = ed25519_dalek::SigningKey::from_bytes(&seed)
        .verifying_key()
        .to_bytes();
    let mut blob = Vec::new();
    put_string(&mut blob, b"ssh-ed25519");
    put_string(&mut blob, &public);
    blob
}

fn rsa_blob(bits: usize, rng: &mut StdRng) -> Vec<u8> {
    let mut n = vec![0u8; bits / 8];
    rng.fill(&mut n[..]);
    n[0] |= 0xc0; // exactly `bits` long, like a product of two bits/2 primes
    *n.last_mut().unwrap() |= 1;
    let mut blob = Vec::new();
    put_string(&mut blob, b"ssh-rsa");
    put_mpint(&mut blob, &[0x01, 0x00, 0x01]);
    put_mpint(&mut blob, &n);
    blob
}

fn ecdsa_blob(rng: &mut StdRng) -> Vec<u8> {
    let secret = loop {
        let bytes: [u8; 32] = rng.gen();
        // Fails only for 0 or values ≥ the curve order (~2^-32).
        if let Ok(sk) = p256::SecretKey::from_slice(&bytes) {
            break sk;
        }
    };
    let point = secret.public_key().to_sec1_bytes();
    let mut blob = Vec::new();
    put_string(&mut blob, b"ecdsa-sha2-nistp256");
    put_string(&mut blob, b"nistp256");
    put_string(&mut blob, &point);
    blob
}

fn line(kind: &str, blob: &[u8], rng: &mut StdRng) -> String {
    format!("{kind} {} {}", STANDARD.encode(blob), comment(rng))
}

fn ed25519_line(rng: &mut StdRng) -> String {
    let blob = ed25519_blob(rng);
    line("ssh-ed25519", &blob, rng)
}

fn rsa_line(bits: usize, rng: &mut StdRng) -> String {
    let blob = rsa_blob(bits, rng);
    line("ssh-rsa", &blob, rng)
}

fn ecdsa_line(rng: &mut StdRng) -> String {
    let blob = ecdsa_blob(rng);
    line("ecdsa-sha2-nistp256", &blob, rng)
}

fn wrap(s: &str, width: usize) -> String {
    s.as_bytes()
        .chunks(width)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Inputs people really paste into "add SSH key" forms, each wrong in one way.
fn invalid(kind: &str, rng: &mut StdRng) -> String {
    match kind {
        // Real format, but DSA: OpenSSH removed it and most services reject it.
        "dss" => {
            let mut blob = Vec::new();
            put_string(&mut blob, b"ssh-dss");
            for len in [128, 20, 128, 128] {
                let mut v = vec![0u8; len];
                rng.fill(&mut v[..]);
                v[0] |= 0x40;
                v[0] &= 0x7f;
                put_mpint(&mut blob, &v);
            }
            line("ssh-dss", &blob, rng)
        }
        "typo" => {
            let blob = ed25519_blob(rng);
            let prefix = [
                "ssh-ed2551",
                "ssh_ed25519",
                "ed25519",
                "rsa-ssh",
                "ssh-rsa2",
            ][rng.gen_range(0..5)];
            line(prefix, &blob, rng)
        }
        "no_prefix" => STANDARD.encode(ed25519_blob(rng)),
        "private" => {
            // Shape of an unencrypted OpenSSH private key, body is filler.
            let mut body = b"openssh-key-v1\0".to_vec();
            put_string(&mut body, b"none");
            put_string(&mut body, b"none");
            put_string(&mut body, b"");
            body.extend_from_slice(&1u32.to_be_bytes());
            put_string(&mut body, &ed25519_blob(rng));
            let mut filler = vec![0u8; 144];
            rng.fill(&mut filler[..]);
            put_string(&mut body, &filler);
            format!(
                "-----BEGIN OPENSSH PRIVATE KEY-----\n{}\n-----END OPENSSH PRIVATE KEY-----",
                wrap(&STANDARD.encode(body), 70)
            )
        }
        "pem" => {
            // Ed25519 SubjectPublicKeyInfo: right key, X.509 format instead of OpenSSH.
            let seed: [u8; 32] = rng.gen();
            let public = ed25519_dalek::SigningKey::from_bytes(&seed)
                .verifying_key()
                .to_bytes();
            let mut der = vec![
                0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
            ];
            der.extend_from_slice(&public);
            format!(
                "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----",
                wrap(&STANDARD.encode(der), 64)
            )
        }
        "ssh2" => {
            let blob = rsa_blob(2048, rng);
            format!(
                "---- BEGIN SSH2 PUBLIC KEY ----\nComment: \"{}\"\n{}\n---- END SSH2 PUBLIC KEY ----",
                comment(rng),
                wrap(&STANDARD.encode(blob), 70)
            )
        }
        "truncated" => {
            let full = rsa_line(2048, rng);
            let cut = rng.gen_range(40..full.len() / 2);
            full[..cut].to_string()
        }
        "mismatch" => {
            // Header says RSA, blob is Ed25519.
            let blob = ed25519_blob(rng);
            line("ssh-rsa", &blob, rng)
        }
        "bad_base64" => {
            let mut b64: Vec<char> = STANDARD.encode(ed25519_blob(rng)).chars().collect();
            for _ in 0..3 {
                let i = rng.gen_range(12..b64.len());
                b64[i] = ['!', '*', '-', '_', '$'][rng.gen_range(0..5)];
            }
            format!(
                "ssh-ed25519 {} {}",
                b64.into_iter().collect::<String>(),
                comment(rng)
            )
        }
        "line_break" => {
            let full = rsa_line(2048, rng);
            let at = rng.gen_range(80..300);
            format!("{}\n{}", &full[..at], &full[at..])
        }
        "empty_blob" => format!("ssh-ed25519  {}", comment(rng)),
        _ => unreachable!("kind comes from INVALID_KINDS"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::SeedableRng;

    fn rng() -> StdRng {
        StdRng::seed_from_u64(7)
    }

    fn read_string<'a>(b: &'a [u8], p: &mut usize) -> &'a [u8] {
        let len = u32::from_be_bytes(b[*p..*p + 4].try_into().unwrap()) as usize;
        let s = &b[*p + 4..*p + 4 + len];
        *p += 4 + len;
        s
    }

    fn parse(line: &str) -> (String, Vec<u8>) {
        let mut parts = line.split(' ');
        let kind = parts.next().unwrap().to_string();
        let blob = STANDARD.decode(parts.next().unwrap()).unwrap();
        (kind, blob)
    }

    #[test]
    fn ed25519_line_is_well_formed() {
        let (kind, blob) = parse(&token("ed25519", "", &mut rng()).unwrap());
        assert_eq!(kind, "ssh-ed25519");
        let mut p = 0;
        assert_eq!(read_string(&blob, &mut p), b"ssh-ed25519");
        assert_eq!(read_string(&blob, &mut p).len(), 32);
        assert_eq!(p, blob.len());
        assert!(STANDARD.encode(&blob).starts_with("AAAAC3NzaC1lZDI1NTE5"));
    }

    #[test]
    fn rsa_line_has_requested_size() {
        for bits in [2048, 4096] {
            let (kind, blob) = parse(&token("rsa", &bits.to_string(), &mut rng()).unwrap());
            assert_eq!(kind, "ssh-rsa");
            let mut p = 0;
            assert_eq!(read_string(&blob, &mut p), b"ssh-rsa");
            assert_eq!(read_string(&blob, &mut p), [1, 0, 1]);
            let n = read_string(&blob, &mut p);
            assert_eq!(n[0], 0, "mpint with high bit set needs a 0x00 prefix");
            assert_eq!((n.len() - 1) * 8, bits);
            assert!(STANDARD.encode(&blob).starts_with("AAAAB3NzaC1yc2E"));
        }
    }

    #[test]
    fn ecdsa_point_is_uncompressed_on_curve() {
        let (kind, blob) = parse(&token("ecdsa", "", &mut rng()).unwrap());
        assert_eq!(kind, "ecdsa-sha2-nistp256");
        let mut p = 0;
        assert_eq!(read_string(&blob, &mut p), b"ecdsa-sha2-nistp256");
        assert_eq!(read_string(&blob, &mut p), b"nistp256");
        let point = read_string(&blob, &mut p);
        assert_eq!(point.len(), 65);
        assert_eq!(point[0], 0x04);
        assert!(p256::PublicKey::from_sec1_bytes(point).is_ok());
    }

    #[test]
    fn every_invalid_kind_is_rejected_by_a_strict_check() {
        let allowed = ["ssh-rsa", "ssh-ed25519", "ecdsa-sha2-nistp256"];
        let strict_ok = |s: &str| {
            let parts: Vec<&str> = s.split(' ').collect();
            if parts.len() < 2 || s.contains('\n') || !allowed.contains(&parts[0]) {
                return false;
            }
            let Ok(blob) = STANDARD.decode(parts[1]) else {
                return false;
            };
            let mut p = 0;
            let mut fields = Vec::new();
            while p < blob.len() {
                let Some(len) = blob.get(p..p + 4) else {
                    return false;
                };
                let len = u32::from_be_bytes(len.try_into().unwrap()) as usize;
                let Some(field) = blob.get(p + 4..p + 4 + len) else {
                    return false;
                };
                fields.push(field);
                p += 4 + len;
            }
            let expected = if parts[0] == "ssh-ed25519" { 2 } else { 3 };
            fields.first() == Some(&parts[0].as_bytes()) && fields.len() == expected
        };
        let mut r = rng();
        for kind in INVALID_KINDS {
            let s = token("invalid", kind, &mut r).unwrap();
            assert!(!strict_ok(&s), "{kind} passed: {s}");
        }
        for _ in 0..20 {
            assert!(strict_ok(&token("key", "", &mut r).unwrap()));
        }
    }

    #[test]
    fn unknown_invalid_kind_is_none() {
        assert!(token("invalid", "nope", &mut rng()).is_none());
    }
}
