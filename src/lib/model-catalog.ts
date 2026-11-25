// T1810 (s848) - keeps the launcher's model knowledge in step with the INSTALLED Claude Code.
//
// `refreshModelCatalog()` asks the backend for the catalog read out of the installed binary and
// installs it into the registry door (`@/generated/cc-capabilities`). The backend re-reads only when
// the binary changed (size or mtime), so calling this at launch and whenever the model picker opens
// costs one stat when nothing moved, and picks up a Claude Code update without a relaunch.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  installLiveModelCatalog,
  liveModelCatalog,
  subscribeModelCatalog,
  type LiveModelCatalog,
} from "@/generated/cc-capabilities";

let inFlight: Promise<void> | null = null;

/** Read the installed Claude Code's model catalog and put it in force. Never throws. */
export function refreshModelCatalog(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = invoke<LiveModelCatalog>("live_model_catalog")
    .then((answer) => installLiveModelCatalog(answer))
    .catch((err: unknown) => {
      // Outside Tauri (tests, a plain browser) there is no backend; the committed catalog stays.
      console.debug("live_model_catalog:", err);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * B180: Claude Code updates itself while the launcher runs (overnight, say), and each window keeps
 * its own copy of the catalog: a read in a popped-out pane's window never reached the main one.
 * Re-read whenever this window comes back to the front; the backend answers from its cache with
 * one stat when the binary did not move. Returns the unsubscribe.
 */
export function watchModelCatalog(target: Window = window): () => void {
  const onFocus = () => void refreshModelCatalog();
  const onVisible = () => {
    if (target.document.visibilityState === "visible") void refreshModelCatalog();
  };
  target.addEventListener("focus", onFocus);
  target.document.addEventListener("visibilitychange", onVisible);
  return () => {
    target.removeEventListener("focus", onFocus);
    target.document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Re-render when a live catalog lands; returns the live answer (null before the first read). */
export function useLiveModelCatalog(): LiveModelCatalog | null {
  return useSyncExternalStore(subscribeModelCatalog, liveModelCatalog, liveModelCatalog);
}
