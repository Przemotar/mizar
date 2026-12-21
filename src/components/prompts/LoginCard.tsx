// B517 (reports 2026-11-16-0955 / -0956 / -0958; the maintainer's pick 2026-11-17: variant 1 of
// docs/redesign/b517/mockups.html) - signing in to Claude Code from the pane, in the question card's
// family. One card walks Claude Code's own /login screens in place:
//   signed out  - a request was refused for an ended login; "Sign in" sends /login to this session;
//   method      - Claude Code's three methods, driven like a question (caret + Enter);
//   browser     - the sign-in URL (Copy / Open) and the code field (paste + Enter), Claude Code's
//                 reason under it when it refuses a code;
//   finishing / success - Claude Code's own lines.
// Every action is a key Claude Code takes on that screen, or the URL it printed: nothing invented.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { AuqMenu } from "@/lib/pty-auq";
import type { SignedOut } from "@/stores/loginStore";
import { isAnthropicSignInUrl } from "@/lib/cc-login";
import { openUrl } from "@/lib/tauri";

interface Props {
  /** Claude Code's /login screen as read (source "login"), or null while none is open. */
  menu: AuqMenu | null;
  /** The pane's session had a request refused for an ended login (null: not known to be). */
  signedOut: SignedOut | null;
  busy?: boolean;
  notice?: string | null;
  onSignIn: () => void;
  onPick: (pos: number) => void;
  onSubmitCode: (code: string) => void;
  onCancel: () => void;
}

export function LoginCard({ menu, signedOut, busy = false, notice = null, onSignIn, onPick, onSubmitCode, onCancel }: Props) {
  const step = menu?.login?.step ?? null;
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const caret = Math.max(0, menu?.options.findIndex((o) => o.selected) ?? 0);
  const [focus, setFocus] = useState(caret);
  useEffect(() => setFocus(caret), [caret, step]);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(t);
  }, [copied]);
  // A refused code: the field keeps what he pasted so he can see it; a new screen clears it.
  useEffect(() => {
    if (step !== "browser") setCode("");
  }, [step]);

  if (!menu && !signedOut) return null;
  // SEC E: the card opens or copies only an Anthropic sign-in address (the parser drops any other).
  const url = menu?.login?.url && isAnthropicSignInUrl(menu.login.url) ? menu.login.url : undefined;
  const foreignHost = menu?.login?.foreignHost;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === "Escape" && menu) {
      e.preventDefault();
      onCancel();
      return;
    }
    if (!menu || step === null) {
      if (e.key === "Enter") {
        e.preventDefault();
        onSignIn();
      }
      return;
    }
    if (step !== "method") return;
    const n = menu.options.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setFocus((f) => Math.min(n - 1, Math.max(0, f + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= n) {
      e.preventDefault();
      setFocus(Number(e.key) - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!busy) onPick(focus);
    }
  };

  const submit = () => {
    const c = code.trim();
    if (c && !busy) onSubmitCode(c);
  };

  return (
    <div
      ref={cardRef}
      className="lc-auq lc-enter-card"
      data-testid="login-card"
      data-step={step ?? "signed-out"}
      aria-busy={busy}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="lc-auq-head">
        <span className="lc-auq-dot" />
        <span data-testid="login-card-title">{menu ? "Login · Claude Code" : "Signed out · Claude Code"}</span>
        {menu && (step === "method" || step === "browser") && (
          <button type="button" className="lc-auq-fold" data-testid="login-cancel" onClick={onCancel} title="Esc: Claude Code ends the login">
            Cancel
          </button>
        )}
      </div>
      {notice && (
        <div className="lc-auq-hint" role="alert" data-testid="login-notice">
          {notice}
        </div>
      )}
      <div className="lc-auq-body">
        {!menu && signedOut && (
          <>
            <div className="lc-auq-question">Your Claude login has ended</div>
            <div className="lc-auq-note" data-testid="login-expired-text">
              {/* B904: its "Please run /login" is what the button does */}
              {signedOut.text.replace(/\s*·\s*Please run \/login\.?$/i, "")}. Sign in again to go on; it signs in every Claude Code
              session on this computer.
            </div>
          </>
        )}
        {step === "method" && menu && (
          <>
            {/* B698: a second-level menu (Console, 3rd-party platforms) brings its own question */}
            <div className="lc-auq-question">{menu.header || "Select login method"}</div>
            {menu.preamble && <div className="lc-auq-note">{menu.preamble}</div>}
            <div className="lc-auq-options">
              {menu.options.map((o, pos) => (
                <button
                  key={o.index}
                  type="button"
                  className="lc-auq-option"
                  data-testid="login-method"
                  data-live={o.selected ? "1" : "0"}
                  data-focus={pos === focus ? "1" : "0"}
                  disabled={busy}
                  onClick={() => onPick(pos)}
                >
                  <span className="lc-auq-line">
                    <span className="lc-auq-label">{o.label}</span>
                    <span className="lc-auq-index">{o.index}</span>
                  </span>
                  {o.desc && <div className="lc-auq-desc">{o.desc}</div>}
                </button>
              ))}
            </div>
          </>
        )}
        {(step === "browser" || step === "finishing") && menu && (
          <>
            <div className="lc-auq-question">Finish signing in in your browser</div>
            {!foreignHost && (
              <div className="lc-auq-note">
                Claude Code opened the sign-in page. If the page shows a code, paste it here.
              </div>
            )}
            {url && (
              <div className="lc-login-url-row">
                <pre className="lc-auq-file lc-login-url" data-testid="login-url" title={url}>
                  <span className="lc-login-url-text">{url}</span>
                </pre>
                <button
                  type="button"
                  className="lc-auq-btn"
                  data-variant="ghost"
                  data-testid="login-copy"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(url)
                      .then(() => setCopied(true))
                      .catch(() => undefined);
                  }}
                >
                  {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  className="lc-auq-btn"
                  data-variant="ghost"
                  data-testid="login-open"
                  onClick={() => void openUrl(url).catch(() => undefined)}
                  title="Open the sign-in page in your browser"
                >
                  Open
                </button>
              </div>
            )}
            {foreignHost && (
              <div className="lc-auq-reason" role="alert" data-testid="login-foreign-url">
                The sign-in address on the terminal goes to {foreignHost}, not to Anthropic, so Mizar does not open or
                copy it. Sign in from the terminal only if you trust that address.
              </div>
            )}
            {step === "browser" ? (
              <div className="lc-login-code-row">
                <input
                  className="lc-auq-input"
                  data-testid="login-code"
                  aria-label="Sign-in code"
                  aria-invalid={menu.login?.error ? true : undefined}
                  placeholder="Paste the code here if the page shows one"
                  value={code}
                  disabled={busy}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submit();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setCode("");
                      cardRef.current?.focus({ preventScroll: true });
                    }
                    e.stopPropagation();
                  }}
                />
                <button type="button" className="lc-auq-btn" data-testid="login-submit" disabled={busy || !code.trim()} onClick={submit}>
                  Submit
                </button>
              </div>
            ) : (
              <div className="lc-auq-note" data-testid="login-finishing">
                Finishing sign-in…
              </div>
            )}
            {menu.login?.error && (
              <div className="lc-auq-reason" role="alert" data-testid="login-error">
                {menu.login.error}
              </div>
            )}
          </>
        )}
        {step === "success" && <div className="lc-auq-question" data-testid="login-success">Login successful</div>}
      </div>
      <div className="lc-auq-foot">
        <span className="lc-auq-keys" data-testid="login-keys">
          {!menu
            ? "Enter sends /login to this session"
            : step === "method"
              ? `↑↓ or 1–${menu.options.length} · Enter chooses · Esc cancels the login`
              : step === "browser"
                ? "Paste the code, then Enter · Esc cancels the login"
                : ""}
        </span>
        {!menu && (
          <button type="button" className="lc-auq-btn" data-testid="login-sign-in" disabled={busy} onClick={onSignIn}>
            Sign in
          </button>
        )}
        {step === "method" && (
          <button type="button" className="lc-auq-btn" data-testid="login-continue" disabled={busy} onClick={() => onPick(focus)}>
            Continue
          </button>
        )}
      </div>
    </div>
  );
}
