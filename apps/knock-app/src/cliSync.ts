import { invoke } from "@tauri-apps/api/core";

export interface CliStatus {
  path: string;
  version: string;
  state: "current" | "updated" | "outdated" | "managed";
  /** Updates it, when another tool owns the binary. */
  command: string | null;
  error: string | null;
}

let running: Promise<CliStatus[]> | null = null;

/**
 * Bring the installed CLI to the app's version. Once per launch; `retry` runs
 * it again.
 */
export function syncCli(retry = false): Promise<CliStatus[]> {
  if (!running || retry) {
    running = invoke<CliStatus[]>("cli_sync").catch((e) => {
      console.error("cli_sync failed", e);
      return [];
    });
  }
  return running;
}
