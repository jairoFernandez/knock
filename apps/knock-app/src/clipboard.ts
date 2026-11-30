import { invoke } from "@tauri-apps/api/core";

// WebKitGTK rejects navigator.clipboard reads, so Linux goes through GTK.
const NATIVE =
  typeof navigator !== "undefined" &&
  /linux/i.test(navigator.platform || navigator.userAgent) &&
  !/android/i.test(navigator.userAgent);

export async function readClipboard(): Promise<string> {
  return NATIVE ? invoke<string>("clipboard_read") : navigator.clipboard.readText();
}

export async function writeClipboard(text: string): Promise<void> {
  return NATIVE ? invoke<void>("clipboard_write", { text }) : navigator.clipboard.writeText(text);
}
