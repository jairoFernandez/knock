import { useState } from "react";
import { t } from "../i18n";
import { base64ToBytes, bytesToBase64, utf8 } from "../security/encoding";
import {
  CLASSICAL_SIZES,
  PQ_ALGOS,
  parsePqPublicKey,
  pqAlgo,
  sizesOf,
  type PqAlgId,
  type PqKeyPair,
} from "../security/pqc";
import { pqRun } from "../security/pqClient";
import { CopyButton, usePersistedField } from "./shared";
import { LocalOnlyNote } from "./securityUi";

function bytes(n: number): string {
  return n >= 1024 ? `${(n / 1024).toFixed(1)} KB (${n} B)` : `${n} B`;
}

function Block({ label, text, secret }: { label: string; text: string; secret?: boolean }) {
  return (
    <div>
      <div className="tools-output-header">
        <span>
          {t(label)}
          {secret && <span className="sec-chip sec-high sec-inline">{t("secret")}</span>}
        </span>
        <CopyButton text={text} />
      </div>
      <pre className="tools-pre sec-key-pre">{text}</pre>
    </div>
  );
}

export function PqcTool() {
  const [algId, setAlgId] = usePersistedField<PqAlgId>("knock.tools.pqc.alg", "ML-KEM-768");
  // Keys, secrets and signatures are never persisted.
  const [pair, setPair] = useState<PqKeyPair | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [peerKey, setPeerKey] = useState("");
  const [kem, setKem] = useState<{ ct: string; ss: string; match: boolean } | null>(null);

  const [message, setMessage] = useState("hello, post-quantum world");
  const [signature, setSignature] = useState("");
  const [verified, setVerified] = useState<boolean | null>(null);

  const algo = pqAlgo(algId);
  const sizes = sizesOf(algId);

  function choose(id: PqAlgId) {
    setAlgId(id);
    setPair(null);
    setKem(null);
    setSignature("");
    setVerified(null);
    setError(null);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const generate = () =>
    run(async () => {
      setPair(await pqRun("generate", algId));
      setKem(null);
      setSignature("");
      setVerified(null);
    });

  const encapsulate = () =>
    run(async () => {
      const pk = peerKey.trim() ? parsePqPublicKey(algId, peerKey) : pair?.publicKey;
      if (!pk) throw new Error(t("Generate a key pair or paste a public key first."));
      const { cipherText, sharedSecret } = await pqRun("encapsulate", algId, pk);
      // Only our own key pair can decapsulate; a pasted key can't be checked here.
      const match = !peerKey.trim() && pair
        ? bytesToBase64(await pqRun("decapsulate", algId, cipherText, pair.secretKey)) === bytesToBase64(sharedSecret)
        : false;
      setKem({ ct: bytesToBase64(cipherText), ss: bytesToBase64(sharedSecret), match });
    });

  const sign = () =>
    run(async () => {
      if (!pair) throw new Error(t("Generate a key pair first."));
      setSignature(bytesToBase64(await pqRun("sign", algId, utf8(message), pair.secretKey)));
      setVerified(null);
    });

  const verify = () =>
    run(async () => {
      const pk = peerKey.trim() ? parsePqPublicKey(algId, peerKey) : pair?.publicKey;
      if (!pk) throw new Error(t("Generate a key pair or paste a public key first."));
      setVerified(await pqRun("verify", algId, base64ToBytes(signature.replace(/\s/g, "")), utf8(message), pk));
    });

  const kems = PQ_ALGOS.filter((a) => a.family === "kem");
  const sigs = PQ_ALGOS.filter((a) => a.family === "sig");

  return (
    <>
      <label className="tools-label">{t("Key encapsulation (replaces ECDH / X25519)")}</label>
      <div className="tools-tabs tools-tabs-wrap">
        {kems.map((a) => (
          <button key={a.id} className={algId === a.id ? "active" : ""} onClick={() => choose(a.id)} disabled={busy}>
            {a.id}
          </button>
        ))}
      </div>
      <label className="tools-label">{t("Signatures (replace RSA / ECDSA / Ed25519)")}</label>
      <div className="tools-tabs tools-tabs-wrap">
        {sigs.map((a) => (
          <button key={a.id} className={algId === a.id ? "active" : ""} onClick={() => choose(a.id)} disabled={busy}>
            {a.id}
          </button>
        ))}
      </div>

      <div className="tools-hint">
        <strong>{algo.standard}</strong> · {t("NIST category {level}", { level: algo.level })} · {t(algo.note)}
      </div>
      <table className="tools-table">
        <thead>
          <tr>
            <th>{t("Algorithm")}</th>
            <th>{t("Public key")}</th>
            <th>{t(sizes.outputLabel === "ciphertext" ? "Ciphertext" : "Signature")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <strong>{algo.id}</strong>
            </td>
            <td>{bytes(sizes.publicKey)}</td>
            <td>{bytes(sizes.output)}</td>
          </tr>
          {CLASSICAL_SIZES.filter((c) => (algo.family === "kem") === (c.outputLabel === "key share")).map((c) => (
            <tr key={c.name} className="sec-dim-row">
              <td>{c.name}</td>
              <td>{bytes(c.publicKey)}</td>
              <td>{bytes(c.output)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <button className="tools-generate" onClick={generate} disabled={busy}>
        {busy ? t("Working…") : t("Generate key pair")}
      </button>
      {error && <div className="tools-error">{error}</div>}

      {pair && (
        <>
          {pair.publicPem && <Block label="Public key (PEM, SPKI)" text={pair.publicPem} />}
          {pair.privatePem && <Block label="Private key (PEM, PKCS#8 seed — OpenSSL 3.5+)" text={pair.privatePem} secret />}
          <Block label="Public key (base64)" text={bytesToBase64(pair.publicKey)} />
          <Block label="Private key (base64, expanded)" text={bytesToBase64(pair.secretKey)} secret />
        </>
      )}

      <label className="tools-label">{t("Other party's public key — PEM or base64 (optional, defaults to the generated one)")}</label>
      <textarea
        className="tools-textarea"
        value={peerKey}
        onChange={(e) => setPeerKey(e.target.value)}
        placeholder="-----BEGIN PUBLIC KEY-----"
        spellCheck={false}
        rows={3}
      />

      {algo.family === "kem" ? (
        <>
          <button className="tools-generate" onClick={encapsulate} disabled={busy}>
            {t("Encapsulate a shared secret")}
          </button>
          {kem && (
            <>
              <Block label="Ciphertext (send to the key owner)" text={kem.ct} />
              <Block label="Shared secret (use as a symmetric key)" text={kem.ss} secret />
              {kem.match ? (
                <div className="sec-ok">✓ {t("Decapsulated with the private key: both sides got the same secret.")}</div>
              ) : (
                <div className="tools-hint">{t("Only the holder of the matching private key can decapsulate this ciphertext.")}</div>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <label className="tools-label">{t("Message")}</label>
          <textarea
            className="tools-textarea"
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              setVerified(null);
            }}
            spellCheck={false}
            rows={2}
          />
          <div className="tools-row">
            <button className="tools-generate" onClick={sign} disabled={busy || !pair}>
              {t("Sign")}
            </button>
            <button className="tools-generate" onClick={verify} disabled={busy || !signature.trim()}>
              {t("Verify")}
            </button>
          </div>
          <div className="tools-output-header">
            <span>{t("Signature (base64)")}</span>
            <CopyButton text={signature} />
          </div>
          <textarea
            className="tools-textarea"
            value={signature}
            onChange={(e) => {
              setSignature(e.target.value);
              setVerified(null);
            }}
            spellCheck={false}
            rows={4}
          />
          {verified === true && <div className="sec-ok">✓ {t("Valid signature.")}</div>}
          {verified === false && <div className="tools-error">{t("Invalid signature for this message and key.")}</div>}
        </>
      )}

      <LocalOnlyNote>
        {t("Runs locally with Knock's own implementation, meant for test keys: it is not constant-time or audited. Keys, secrets and signatures are never saved.")}
      </LocalOnlyNote>
    </>
  );
}
