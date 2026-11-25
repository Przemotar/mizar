// T320 Phase 5: first-launch auth detection (Q6 = B).
//
// R04 (pre-release review 2026-09-29): this used to (1) pass anyone whose `claude --version` ran,
// signed in or not, and (2) offer "Log in with Claude Code", which opened a READ-ONLY view of a
// login PTY - Claude Code's sign-in needs arrow keys, Enter and a pasted code, so nobody could
// follow it. The check now asks `claude auth status` (backend `auth_check`), and a user who is not
// signed in gets the one step that works: run `claude auth login` in a terminal, then check again.
// "Continue anyway" stays for setups the status cannot see (an API key in the environment, a cloud
// provider), so the gate never locks anyone out.

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useClaudeInstallStore, useClaudeMissing } from "@/stores/claudeInstallStore";
import { Z } from "@/lib/z-layers";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "../ui/CopySwap";
import { PRODUCT } from "@/lib/product";

interface AuthStatus {
  authenticated: boolean;
  error?: string;
}

interface Props {
  onAuthenticated: () => void;
}

type AuthStage = "checking" | "needs-login" | "authenticated" | "error";

export const LOGIN_COMMAND = "claude auth login";
/** What the backend says when `claude auth status` reports no sign-in (auth.rs). */
const NOT_SIGNED_IN = "Claude Code is installed but not signed in.";

export function AuthOnboardingModal({ onAuthenticated }: Props) {
  const [stage, setStage] = useState<AuthStage>("checking");
  const [error, setError] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const copied = useCopied(); // B183 (12): the B103 morph

  const check = useCallback(async (): Promise<void> => {
    try {
      const status = await invoke<AuthStatus>("auth_check");
      // s382 A9: a null/undefined status crashed the gate with a raw TypeError.
      if (status?.authenticated) {
        setStage("authenticated");
        onAuthenticated();
      } else {
        setStage("needs-login");
        setError(status?.error ?? "Claude Code is not signed in.");
      }
    } catch (e) {
      setStage("error");
      setError(String(e));
    }
  }, [onAuthenticated]);

  // B563: the sign-in is asked of Claude Code, so with Claude Code missing the check could only fail
  // with the spawn error on top of the not-found screen. It waits for the install probe and runs once
  // Claude Code is there (or the probe could not tell).
  const missing = useClaudeMissing();
  const probing = useClaudeInstallStore((s) => s.checking || !s.started);
  useEffect(() => useClaudeInstallStore.getState().ensure(), []);
  useEffect(() => {
    if (probing || missing) return;
    void check();
  }, [check, probing, missing]);

  const recheck = async () => {
    setRechecking(true);
    await check();
    setRechecking(false);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(LOGIN_COMMAND);
      copied.flash();
    } catch {
      /* the command is on screen to type */
    }
  };

  // T1827: nothing on screen while the check runs - the shell is already usable underneath, and a
  // check that passes (every start but the first) should not flash a screen at all.
  if (stage === "authenticated" || stage === "checking") return null;

  // B171: the shell's look without the shell's behaviour (the gate stays above every dialog and has
  // no Esc or backdrop close): the centred scrim, a headless .lc-dialog card, the neutral primary.
  return (
    <div className="lc-scrim is-centered" style={{ zIndex: Z.gate }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sign in to Claude Code"
        data-testid="auth-gate"
        className="lc-dialog is-card"
        style={{ width: 560, maxWidth: "90%" }}
      >
        {stage === "needs-login" && (
          <>
            <div>
              <div className="label-eyebrow">First launch</div>
              <h2 className="lc-dialog-card-title" style={{ marginTop: 6 }}>
                Sign in to Claude Code
              </h2>
            </div>
            <p className="lc-dialog-text">
              {PRODUCT} runs your installed Claude Code, and it is not signed in yet. Sign in once in a terminal:
            </p>
            <div className="lc-dialog-row is-nowrap">
              <code data-testid="auth-login-command" className="lc-dialog-well is-line">
                {LOGIN_COMMAND}
              </code>
              <button type="button" className="btn-ghost" onClick={() => void copy()}>
                <CopySwap copied={copied.copied} swapClass={copied.swapClass} />
              </button>
            </div>
            <p className="lc-dialog-hint">Follow its steps in the browser, then come back here.</p>
            {/* the body already says "not signed in"; only another reason is worth a line */}
            {error && error !== NOT_SIGNED_IN && (
              <p data-testid="auth-gate-reason" className="lc-dialog-hint">
                {error}
              </p>
            )}
            <div className="lc-dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                data-testid="auth-continue"
                title="For an API key or a cloud provider Claude Code is already set up for"
                onClick={() => {
                  setStage("authenticated");
                  onAuthenticated();
                }}
              >
                Continue anyway
              </button>
              <button
                type="button"
                className="btn-primary"
                data-testid="auth-recheck"
                disabled={rechecking}
                onClick={() => void recheck()}
              >
                {rechecking ? "Checking…" : "I signed in - check again"}
              </button>
            </div>
          </>
        )}
        {stage === "error" && (
          <>
            <h2 className="lc-dialog-card-title">Could not check the sign-in</h2>
            <p className="lc-dialog-error" style={{ fontSize: 13 }}>
              {error}
            </p>
            <div className="lc-dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setStage("authenticated");
                  onAuthenticated();
                }}
              >
                Continue anyway
              </button>
              <button type="button" className="btn-primary" onClick={() => void recheck()}>
                Try again
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
