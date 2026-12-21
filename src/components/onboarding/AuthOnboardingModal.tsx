// T320 Phase 5: first-launch auth detection (Q6 = B).
//
// R04 (pre-release review 2026-09-29): this used to (1) pass anyone whose `claude --version` ran,
// signed in or not, and (2) offer "Log in with Claude Code", which opened a READ-ONLY view of a
// login PTY - Claude Code's sign-in needs arrow keys, Enter and a pasted code, so nobody could
// follow it. The check now asks `claude auth status` (backend `auth_check`), and a user who is not
// signed in gets the one step that works: run `claude auth login` in a terminal, then check again.
// "Skip for now" stays for setups the status cannot see (an API key in the environment, a cloud
// provider), so the gate never locks anyone out.
//
// B848 (before 0.2): a stranger was sent to a terminal command first, though Mizar
// can run Claude Code's own sign-in itself (`account_sign_in`, B206: `claude auth login --claudeai`,
// the browser opens). Sign in is the first step now; the command stays as the fallback (a Console
// account, a machine where the browser cannot open), and the window asks Claude Code again every few
// seconds, so a sign-in finished anywhere lets the user in without a click.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listenEvent } from "@/lib/tauri";
import { pollWhileVisible } from "@/lib/visible-poll";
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

/** B848: how often the window asks Claude Code again while it waits for a sign-in. */
export const AUTH_RECHECK_MS = 4000;
/** The grace a login of Mizar's own gets to end after the sign-in was seen, before it is cancelled. */
export const SIGN_IN_FINISH_MS = 15_000;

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

  // B848: the sign-in Mizar runs itself; `url` is the page's address for when the browser did not open.
  const [signing, setSigning] = useState<{ url: string | null } | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const linkCopied = useCopied();

  // B848: a sign-in finished anywhere (the browser, a terminal) lets the user in without a click.
  // The review of 12.12: one check at a time (each runs `claude auth status`, up to 20 s on a slow
  // first start), and a failed background check changes nothing on screen - only a sign-in seen
  // lets the user in (a failure would have hidden the Cancel of a sign-in still running).
  const polling = useRef(false);
  useEffect(() => {
    if (stage !== "needs-login") return;
    let first = true;
    return pollWhileVisible(() => {
      if (first) {
        first = false; // the check that showed this window just ran
        return;
      }
      if (polling.current) return;
      polling.current = true;
      void invoke<AuthStatus>("auth_check")
        .then((status) => {
          if (status?.authenticated) {
            setStage("authenticated");
            onAuthenticated();
          }
        })
        .catch(() => undefined)
        .finally(() => (polling.current = false));
    }, AUTH_RECHECK_MS);
  }, [stage, onAuthenticated]);

  // The reviews of 12.12: Mizar's own `claude auth login` must not outlive the window (left running
  // it held the one sign-in slot for 15 min). Skip for now (the window goes unsigned) cancels it
  // at once; a sign-in seen by the background check cancels it only after SIGN_IN_FINISH_MS - it may
  // be Mizar's own login, signed in and still finishing (the token stored, the process not ended).
  const signingNow = useRef(false);
  const authed = useRef(false);
  useEffect(() => {
    if (stage !== "authenticated") return;
    authed.current = true;
    if (signingNow.current)
      window.setTimeout(() => {
        if (signingNow.current) void invoke("account_sign_in_cancel").catch(() => {});
      }, SIGN_IN_FINISH_MS);
  }, [stage]);
  useEffect(
    () => () => {
      if (signingNow.current && !authed.current) void invoke("account_sign_in_cancel").catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (!signing) return;
    return listenEvent<string>("account-sign-in-url", (url) => setSigning((p) => (p ? { url } : p)));
  }, [signing != null]); // eslint-disable-line react-hooks/exhaustive-deps

  const signIn = async () => {
    setSignInError(null);
    setSigning({ url: null });
    signingNow.current = true;
    try {
      await invoke("account_sign_in");
      signingNow.current = false;
      setSigning(null);
      await check();
    } catch (e) {
      signingNow.current = false;
      setSigning(null);
      // his own Cancel needs no red line
      if (!/^Sign-in cancelled/.test(String(e))) setSignInError(String(e));
    }
  };
  const cancelSignIn = () => void invoke("account_sign_in_cancel").catch(() => {});
  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      linkCopied.flash();
    } catch {
      /* nothing to fall back to: the terminal command is on screen */
    }
  };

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
            <p className="lc-dialog-text" role="status" data-testid={signing ? "auth-signing" : undefined}>
              {/* B904: once the browser has it, the one thing left to do is said first, and once */}
              {signing
                ? "Finish signing in in your browser. This window closes by itself."
                : `${PRODUCT} runs your installed Claude Code, and it is not signed in yet. Sign in once with your Claude account; the page opens in your browser.`}
            </p>
            {signing?.url && (
              <div className="lc-dialog-row">
                <button type="button" className="btn-ghost" data-testid="auth-sign-in-copy" onClick={() => void copyLink(signing.url!)}>
                  <CopySwap copied={linkCopied.copied} swapClass={linkCopied.swapClass} idle="Browser did not open? Copy the link" />
                </button>
              </div>
            )}
            {signInError && (
              <p data-testid="auth-sign-in-error" className="lc-dialog-error" role="alert" style={{ fontSize: 13 }}>
                {signInError}
              </p>
            )}
            {/* the body already says "not signed in"; only another reason is worth a line */}
            {error && error !== NOT_SIGNED_IN && (
              <p data-testid="auth-gate-reason" className="lc-dialog-hint">
                {error}
              </p>
            )}
            <p className="lc-dialog-hint" style={{ marginBottom: 4 }}>
              Or sign in from a terminal, for example with an Anthropic Console account:
            </p>
            <div className="lc-dialog-row is-nowrap is-copy">
              <code data-testid="auth-login-command" className="lc-dialog-well is-line">
                {LOGIN_COMMAND}
              </code>
              <button type="button" className="btn-ghost" onClick={() => void copy()}>
                <CopySwap copied={copied.copied} swapClass={copied.swapClass} />
              </button>
            </div>
            {!signing && <p className="lc-dialog-hint">This window closes by itself once Claude Code is signed in.</p>}
            <div className="lc-dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                data-testid="auth-continue"
                title="For an API key or a cloud provider Claude Code is already set up for"
                onClick={() => {
                  if (signing) cancelSignIn();
                  setStage("authenticated");
                  onAuthenticated();
                }}
              >
                Skip for now
              </button>
              <button
                type="button"
                className="btn-ghost"
                data-testid="auth-recheck"
                disabled={rechecking}
                onClick={() => void recheck()}
              >
                {rechecking ? "Checking…" : "Check again"}
              </button>
              {signing ? (
                <button type="button" className="btn-ghost" data-testid="auth-sign-in-cancel" onClick={cancelSignIn}>
                  Cancel sign-in
                </button>
              ) : (
                <button type="button" className="btn-primary" data-testid="auth-sign-in" onClick={() => void signIn()}>
                  Sign in
                </button>
              )}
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
                Skip for now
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
