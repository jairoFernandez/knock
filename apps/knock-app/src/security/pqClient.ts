import { PQ_OPS, type PqOp, type PqRequest, type PqResponse } from "./pqWorker.js";

type Fn<K extends PqOp> = (typeof PQ_OPS)[K];

let worker: Worker | null | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL("./pqWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<PqResponse>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.value);
      else p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      // A worker that fails to load or crashes: fail what is in flight and run on the main thread from now on.
      for (const p of pending.values()) p.reject(new Error(e.message || "PQ worker failed"));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

/** Runs a PQ operation in a Web Worker, or inline if workers are unavailable. */
export function pqRun<K extends PqOp>(op: K, ...args: Parameters<Fn<K>>): Promise<ReturnType<Fn<K>>> {
  const w = getWorker();
  if (!w) {
    try {
      return Promise.resolve((PQ_OPS[op] as (...a: unknown[]) => ReturnType<Fn<K>>)(...args));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ id, op, args } satisfies PqRequest);
  });
}
