// s804 (user: "is the case of claude code missing from the machine handled?") — the answer was no, so
// this is it.
//
// WHAT WAS WRONG. The launcher runs Claude Code; without it, it can do nothing at all. Yet the
// binary was only resolved at SPAWN time, so a machine without it showed a completely healthy app —
// projects, panes, an inviting input box — and failed at the first click, with the real reason
// ("install via npm ... or the native installer") buried inside an error toast. The state existed;
// nothing displayed it.
//
// WHAT IT DOES NOT DO. It never installs anything on its own or behind a modal. B599 (owner
// 2026-11-23: "an Install button that opens a terminal and installs it by itself"): one click opens a
// VISIBLE terminal running Anthropic's own installer (the line shown here), so every line it runs is
// on screen; the screen re-checks quietly and closes once Claude Code answers. B848: the sign-in is
// then Mizar's own window (the terminal no longer runs one; two at once hid Mizar's).
// The commands stay to copy (npm, a Linux with no known terminal).

import { useEffect, useState } from "react";
import { useClaudeInstallStore } from "@/stores/claudeInstallStore";
import { installClaudeCode } from "@/lib/tauri";
import { Z } from "@/lib/z-layers";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "../ui/CopySwap";
import { isWindowsPlatform } from "@/lib/platform-keys";
import { PRODUCT } from "@/lib/product";

// B561: the native installer leads - on Windows npm installs a .cmd shim, which a pseudo-console
// can stall (src-tauri/src/path.rs); npm stays as the second way.
const NATIVE_CMD = isWindowsPlatform()
  ? "irm https://claude.ai/install.ps1 | iex"
  : "curl -fsSL https://claude.ai/install.sh | bash";
const NATIVE_SHELL = isWindowsPlatform() ? "PowerShell" : "a terminal";
const NPM_CMD = "npm install -g @anthropic-ai/claude-code";
const TERMINAL = isWindowsPlatform() ? "a PowerShell window" : "a terminal window";
/** B599: how often the screen asks again while an install runs, and for how long. */
const POLL_MS = 3000;
const POLL_FOR_MS = 15 * 60 * 1000;

type Install = { state: "idle" } | { state: "running"; since: number } | { state: "failed"; error: string };

export function ClaudeMissingGate() {
  // B563: the probe lives in a store the version banner and the sign-in check read too. A failing
  // probe is "unknown", never "missing" (the store says why).
  const status = useClaudeInstallStore((s) => s.status);
  const checking = useClaudeInstallStore((s) => s.checking || !s.started);
  const recheck = useClaudeInstallStore((s) => s.check);
  const [dismissed, setDismissed] = useState(false);
  const copy = useCopied(); // B183 (12): the B103 morph
  const check = () => void recheck();
  const [install, setInstall] = useState<Install>({ state: "idle" });
  const startInstall = () => {
    installClaudeCode()
      .then(() => setInstall({ state: "running", since: Date.now() }))
      .catch((err: unknown) => setInstall({ state: "failed", error: String(err) }));
  };

  useEffect(() => useClaudeInstallStore.getState().ensure(), []);

  // B599: while the installer's window works, ask again every few seconds (quietly: a visible
  // "checking" would blink the screen away); the screen closes by itself once Claude Code answers.
  useEffect(() => {
    if (install.state !== "running") return;
    const since = install.since;
    const t = window.setInterval(() => {
      if (Date.now() - since > POLL_FOR_MS) return window.clearInterval(t);
      void useClaudeInstallStore.getState().poll();
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [install]);

  // Never gate on "still checking" — a slow probe must not flash a scary modal.
  if (checking || !status || status.found || dismissed) return null;

  // B171: the shell's look (the centred scrim, a headless .lc-dialog card, data in wells, the neutral
  // primary); it stays a gate above every dialog, not a shell Dialog.
  return (
    <div data-testid="claude-missing-gate" className="lc-scrim is-centered" style={{ zIndex: Z.gate }}>
      <div className="lc-dialog is-card" style={{ width: 560 }}>
        <h2 className="lc-dialog-card-title">Claude Code not found</h2>
        <p className="lc-dialog-text">
          {PRODUCT} runs the Claude Code on your computer, and there is none yet. Install opens {TERMINAL} with
          Anthropic's installer (the command below). This window closes by itself once Claude Code is there,
          and {PRODUCT} then helps you sign in.
        </p>

        {/* The verbatim reason, not a paraphrase: "found but won't run" needs a different fix from
            "not on PATH", and only the actual message distinguishes them. */}
        {status.error && (
          <pre className="lc-dialog-well" style={{ fontSize: 11, color: "var(--fg-muted)" }}>
            {status.error}
            {status.path && `\npath: ${status.path}`}
          </pre>
        )}

        <div className="lc-dialog-group">
          <div className="lc-dialog-hint is-secondary">Install it in {NATIVE_SHELL}:</div>
          <div className="lc-dialog-row is-nowrap">
            <code className="lc-dialog-well is-line">{NATIVE_CMD}</code>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                void navigator.clipboard
                  .writeText(NATIVE_CMD)
                  .then(copy.flash)
                  .catch((err: unknown) => console.warn("clipboard:", err));
              }}
            >
              <CopySwap copied={copy.copied} swapClass={copy.swapClass} />
            </button>
          </div>
        </div>

        <p className="lc-dialog-hint is-secondary">
          Or with npm: <span className="lc-dialog-path">{NPM_CMD}</span>
        </p>

        {install.state === "running" && (
          <p className="lc-dialog-hint" data-testid="claude-install-running" role="status">
            Installing in {TERMINAL}. This window closes by itself once Claude Code is found.
          </p>
        )}
        {install.state === "failed" && (
          <p className="lc-dialog-hint" data-testid="claude-install-failed" role="alert">
            Could not open {TERMINAL} ({install.error}). Copy the command above into a terminal instead.
          </p>
        )}

        <div className="lc-dialog-actions">
          {/* Dismissable on purpose: the probe can be wrong (an unusual install location, a
              sandboxed shell), and trapping someone behind a modal that is mistaken about their
              machine is worse than letting them try. */}
          <button type="button" className="btn-ghost" onClick={() => setDismissed(true)}>
            Continue anyway
          </button>
          <button type="button" className="btn-ghost" onClick={check}>
            Re-check
          </button>
          <button type="button" className="btn-primary" data-testid="claude-install-start" onClick={startInstall}>
            {install.state === "running" ? "Open the installer again" : "Install Claude Code"}
          </button>
        </div>
      </div>
    </div>
  );
}
