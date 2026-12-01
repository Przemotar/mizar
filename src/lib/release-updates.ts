// T1843 installer card 2 (s850) - the RELEASE update channel: the Tauri updater, driven from Rust
// (`src-tauri/src/updater.rs`) so the feed URL can be overridden for tests (`LC_UPDATE_ENDPOINT`).
// Signature verification happens in the plugin against the public key compiled into the app; this
// side only asks, shows and triggers.

import { Channel, invoke } from "@tauri-apps/api/core";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";

/** `update_check` answer (Rust `UpdateCheck`, serde tag = "kind"). */
export type UpdateCheck =
  /** B614: `failed_install` = the version the last apply handed to the installer, when it did not land. */
  | { kind: "current"; current: string; failed_install?: string }
  | {
      kind: "available";
      current: string;
      failed_install?: string;
      version: string;
      notes: string | null;
      date: string | null;
    }
  /** This build has no feed or no public key configured: the channel cannot run, which is NOT "up to date". */
  | { kind: "unconfigured"; current: string; reason: string };

/** `update_download` progress events (Rust `UpdateEvent`). */
export type UpdateEvent =
  | { kind: "progress"; downloaded: number; total: number | null }
  | { kind: "downloaded" }
  | { kind: "installing" };

/** Which update channels this copy offers (Rust `UpdateChannels`, card 3). */
export interface UpdateChannels {
  release: boolean;
  source: boolean;
}

/** B630: the feed this copy follows - Stable, or the Beta he opts into (Settings > Updates). */
export type UpdateChannel = "stable" | "beta";
export const CHANNEL_KEY = "lc-update-channel";

export function readUpdateChannel(): UpdateChannel {
  return readLocalJson<unknown>(CHANNEL_KEY, "stable") === "beta" ? "beta" : "stable";
}

export function writeUpdateChannel(c: UpdateChannel): void {
  writeLocalJson(CHANNEL_KEY, c);
}

export function updateCheck(channel: UpdateChannel = readUpdateChannel()): Promise<UpdateCheck> {
  return invoke<UpdateCheck>("update_check", { channel });
}

/** B143: download + verify the update on offer without installing it; resolves to its version. */
export function updateDownload(
  onEvent: (ev: UpdateEvent) => void,
): Promise<string> {
  const channel = new Channel<UpdateEvent>();
  channel.onmessage = onEvent;
  return invoke<string>("update_download", { onEvent: channel });
}

/** B143: install what `updateDownload` holds, then restart (does not return on success). */
export function updateApply(): Promise<void> {
  return invoke<void>("update_apply");
}

export function updateChannels(): Promise<UpdateChannels> {
  return invoke<UpdateChannels>("update_channels");
}

/** The automatic check (at start and every AUTO_CHECK_INTERVAL_MS). ON unless switched off. */
export const AUTO_CHECK_KEY = "lc-update-auto-check";
export const AUTO_CHECK_DELAY_MS = 15 * 1000;
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function readAutoCheck(): boolean {
  try {
    return window.localStorage.getItem(AUTO_CHECK_KEY) !== "false";
  } catch {
    return true;
  }
}

export function writeAutoCheck(on: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CHECK_KEY, on ? "true" : "false");
  } catch {
    /* private mode - the in-memory default stands */
  }
}
