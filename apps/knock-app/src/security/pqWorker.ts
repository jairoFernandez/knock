// Runs the PQ operations off the UI thread: SLH-DSA signing takes seconds.
import { generatePqKeyPair, pqDecapsulate, pqEncapsulate, pqSign, pqVerify } from "./pqc.js";

export const PQ_OPS = {
  generate: generatePqKeyPair,
  encapsulate: pqEncapsulate,
  decapsulate: pqDecapsulate,
  sign: pqSign,
  verify: pqVerify,
};

export type PqOp = keyof typeof PQ_OPS;

export interface PqRequest {
  id: number;
  op: PqOp;
  args: unknown[];
}

export type PqResponse = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

// Only wire the message handler inside a worker; the main thread imports PQ_OPS as a fallback.
if (typeof window === "undefined" && typeof self !== "undefined") {
  self.onmessage = (e: MessageEvent<PqRequest>) => {
    const { id, op, args } = e.data;
    let res: PqResponse;
    try {
      res = { id, ok: true, value: (PQ_OPS[op] as (...a: unknown[]) => unknown)(...args) };
    } catch (err) {
      res = { id, ok: false, error: (err as Error).message };
    }
    self.postMessage(res);
  };
}
