# Decisions

## 2026-12-09 — Post-quantum crypto implemented in-house, no libraries

**Context.** The tools panel gained two post-quantum tools: *Post-quantum crypto*
(generate keys, encapsulate, sign/verify) and *Quantum readiness* (audit pasted
keys, certificates, JWTs and TLS/SSH config). A first version used
`@noble/post-quantum`, which brings `@noble/hashes`, `@noble/curves` and
`@noble/ciphers` with it.

**Decision.** Implement the algorithms ourselves in
`apps/knock-app/src/security/pq/` and drop the dependency:

| File | Contents | Standard |
|---|---|---|
| `keccak.ts` | Keccak-f[1600], SHA3-256/512, SHAKE128/256 | FIPS 202 |
| `mlkem.ts` | ML-KEM-512/768/1024 | FIPS 203 |
| `mldsa.ts` | ML-DSA-44/65/87 | FIPS 204 |
| `slhdsa.ts` | SLH-DSA-SHAKE-128s/128f/192f/256f | FIPS 205 |
| `x25519.ts`, `xwing.ts` | X25519 and the X-Wing hybrid KEM | RFC 7748, draft-connolly-cfrg-xwing-kem |

- SLH-DSA ships only the SHAKE parameter sets, so the one primitive under
  every scheme is Keccak and there is no SHA-2 code to maintain.
- *Quantum readiness* does no cryptography (it reads OIDs and algorithm names)
  and must stay free of any crypto code beyond DER parsing.

**Why.** Keep Knock free of third-party code where reasonable: fewer supply-chain
risks and no upgrade churn for a feature that is a developer tool.

**Consequences / rules.**
- This code is for **generating test material and learning**, not for
  protecting production secrets. It is not constant-time (X25519 uses BigInt,
  JS gives no timing guarantees) and has not been audited. The UI must keep
  saying keys are local and for testing.
- Correctness is pinned by tests that do not depend on any JS library:
  `node:crypto` for SHA-3/SHAKE, RFC/draft test vectors, and fixtures produced
  with OpenSSL ≥ 3.5 (keys from the same seed, cross encapsulation and
  signature verification in both directions). Any change to `src/security/pq/`
  must keep those tests green and add fixtures for new parameter sets.
- Encodings follow the IETF documents: SPKI public keys, seed-only PKCS#8 for
  ML-KEM (RFC 9935) and ML-DSA (RFC 9881), raw PKCS#8 for SLH-DSA (RFC 9909).
- Security news about these algorithms and their implementations is checked
  weekly (scheduled task "PQC security watch"); findings that affect us become
  an entry below or a fix.

**State at adoption.** ML-KEM, ML-DSA and SLH-DSA match OpenSSL 3.6.5 byte for
byte (keys from seed, deterministic signatures, cross encaps/decaps), and
OpenSSL reads the PKCS#8 files the tool exports. OpenSSL has no X-Wing, so
`xwing.ts` is pinned by the official test vectors of
draft-connolly-cfrg-xwing-kem-11 (Appendix C). The tool runs every operation
in a Web Worker (`pqWorker.ts`), so SLH-DSA-SHAKE-128s signing (~2.6 s) does
not freeze the UI.

**Revisit if** Knock ever uses these keys for real protection (then use an
audited, constant-time implementation, e.g. OpenSSL via Rust), or WebCrypto in
the shipped webviews gains ML-KEM/ML-DSA.

## 2026-12-21 — Diagrams and kanban boards in notes, drawn in-house

**Decision.** Notes draw ```` ```mermaid ````, ```` ```uml ```` and ```` ```kanban ````
blocks with our own code, no Mermaid/PlantUML/layout library
(`apps/knock-app/src/diagrams.ts`, `diagramLayout.ts`, `diagramSeq.ts`,
`kanban.ts`; styles in `noteBlocks.css`).

- Mermaid subset: flowchart, sequence, class, state, ER, pie. `uml` takes the
  PlantUML subset for sequence, class and state. Anything else shows an error
  box with the source, so a note never breaks.
- Output is one SVG using `dg-*` classes and `--dg-*` tokens (theme and HTML
  export), text measured with a width table (no DOM, so it is unit-tested in
  node). Flowchart, state, class and ER share one layered layout.
- Kanban is plain text (`## Column`, `- card`); ◀ ▶ in the preview rewrite the
  block (`moveKanbanCard`), finding it by a hash of its content.
- Agents learn it from `AGENTS.md`, the MCP instructions and the
  `knock-notes` skill that `knock agents init` writes to
  `.claude/skills/knock-notes/SKILL.md`. Keep those three in step with what
  the parsers accept.

**Revisit if** users need mermaid types we skip (gantt, mindmap…) often enough
to justify the code, or layouts of big graphs look poor.

## PQC security watch log

<!-- One line per relevant item: date — source — what it affects — action taken. -->
