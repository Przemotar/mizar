// T1805 (s848): frontend crashes are written into the app log file.
//
// The owner's launcher broke when a 7th tab opened; he had to kill it, and the webview's errors
// existed only in a devtools console nobody had open. Every catcher that sees a crash - the React
// error boundary, `window.onerror`, an unhandled promise rejection - now sends one line to the Rust
// side (`log_frontend_error`), which writes it into the same log file as the backend.

import { invoke } from "@tauri-apps/api/core";

export type CrashSource = "error-boundary" | "window.onerror" | "unhandledrejection";
export type CrashWriter = (source: CrashSource, message: string) => void;
export type InfoWriter = (message: string) => void;

/** T1822 B2 row 3 (s849): browser warnings that are not crashes. The owner's log held 200 of 200
 *  ERROR lines of the ResizeObserver one - the cap was spent on it and every real error after it
 *  was dropped. Each is written ONCE per session, as INFO; it never counts toward the cap. */
const KNOWN_BENIGN = [/^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/];

export function isKnownBenign(message: string): boolean {
  return KNOWN_BENIGN.some((re) => re.test(message));
}

/** A crash storm (an error thrown on every render) must not fill the log; the first lines name it. */
export const MAX_CRASH_LINES = 200;

export function describeError(err: unknown): string {
  if (err instanceof Error) return err.stack ? `${err.message}\n${err.stack}` : err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

let written = 0;

/** The default writer: IPC to the app log. Never throws - a crash logger that crashes hides both. */
export const writeToAppLog: CrashWriter = (source, message) => {
  if (written >= MAX_CRASH_LINES) return;
  written += 1;
  const suffix = written === MAX_CRASH_LINES ? " (crash log cap reached; later errors dropped)" : "";
  invoke("log_frontend_error", { source, message: message + suffix }).catch(() => {});
};

/** The INFO writer: IPC to the app log at info level. Never throws. */
export const writeInfoToAppLog: InfoWriter = (message) => {
  invoke("log_frontend_info", { message }).catch(() => {});
};

/** Install the window-level catchers. Returns the uninstall function. */
export function installCrashLog(
  target: Window,
  write: CrashWriter = writeToAppLog,
  info: InfoWriter = writeInfoToAppLog,
): () => void {
  const benignSeen = new Set<string>();
  const onError = (e: ErrorEvent) => {
    const described = describeError(e.error ?? e.message);
    if (isKnownBenign(described)) {
      if (!benignSeen.has(described)) {
        benignSeen.add(described);
        info(`[window.onerror] known-benign, logged once per session: ${described}`);
      }
      return;
    }
    const where = e.filename ? ` at ${e.filename}:${e.lineno}:${e.colno}` : "";
    write("window.onerror", `${described}${where}`);
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    write("unhandledrejection", describeError(e.reason));
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
