// B206 (owner 2026-10-15, pick A of docs/redesign/b206/; sign-in only): the initials in the sidebar
// footer open a small popover - who is signed in (name, email, plan) and ONE action, Sign in to
// another account, which runs Claude Code's own `claude auth login` (the browser opens). The new
// login replaces the old one; running sessions move to it at their next refresh. B265 (owner
// 2026-10-21): the red near-limit Switch chip beside the initials is gone - squeezed by the Update
// chip it read "Sw", and he would rather not have it; the popover behind the initials stays.
//
// Portaled to <body> with a fixed position above the initials, like the Projects "+" popover.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogIn, UserRound } from "lucide-react";
import { refreshUsageNow } from "@/lib/use-usage-quota";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "../ui/CopySwap";

export interface Account {
  display_name: string | null;
  email: string | null;
  plan: string | null;
  initials: string | null;
}

export const SWITCH_NOTE = "Running sessions move to it at their next refresh.";

type Phase = { kind: "idle" } | { kind: "signing"; url: string | null } | { kind: "error"; text: string };

export function AccountMenu({
  account,
  onAccount,
  title,
  ariaLabel,
}: {
  account: Account | null;
  onAccount: (a: Account | null) => void;
  title: string;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const btn = useRef<HTMLButtonElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    setPos({ left: Math.max(8, r.left - 4), bottom: window.innerHeight - r.top + 8 });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t || box.current?.contains(t) || btn.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  // The sign-in page's address, for when the browser did not open by itself.
  useEffect(() => {
    if (phase.kind !== "signing") return;
    let off: (() => void) | undefined;
    listen<string>("account-sign-in-url", (e) => setPhase((p) => (p.kind === "signing" ? { kind: "signing", url: e.payload } : p)))
      .then((f) => (off = f))
      .catch(() => {});
    return () => off?.();
  }, [phase.kind]);

  const signIn = async () => {
    setPhase({ kind: "signing", url: null });
    try {
      const next = await invoke<Account | null>("account_sign_in");
      onAccount(next ?? null);
      refreshUsageNow();
      setPhase({ kind: "idle" });
      setOpen(false);
    } catch (err) {
      setPhase({ kind: "error", text: String(err) });
    }
  };
  const cancel = () => {
    void invoke("account_sign_in_cancel").catch(() => {});
  };
  // B183 (12): the link copy stays in the open popover, so it says "Copied" itself (the B103 morph).
  const linkCopy = useCopied();
  const copy = (url: string) => {
    navigator.clipboard?.writeText(url).then(linkCopy.flash, () => {});
  };

  const name = account?.display_name ?? account?.email ?? "Signed-in account";
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="lc-sb-avatar"
        data-testid="footer-account"
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {account?.initials ?? <UserRound size={14} aria-hidden />}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={box}
            className="lc-sb-popover lc-enter-fade"
            role="dialog"
            aria-label="Account"
            data-testid="account-popover"
            style={{ left: pos.left, bottom: pos.bottom }}
          >
            <div className="lc-acct">
              <span className="lc-acct-av" aria-hidden>
                {account?.initials ?? <UserRound size={14} />}
              </span>
              <span className="lc-acct-who">
                <span className="lc-acct-name">{name}</span>
                {account?.display_name && account.email && <span className="lc-acct-mail">{account.email}</span>}
              </span>
              {account?.plan && <span className="lc-acct-plan">{account.plan}</span>}
            </div>
            <div className="lc-sb-popover-sep" />
            {phase.kind === "signing" ? (
              <div className="lc-acct-wait" data-testid="account-signing">
                <span>Finish signing in in your browser…</span>
                <button type="button" className="lc-acct-link" onClick={cancel} data-testid="account-sign-in-cancel">
                  Cancel
                </button>
                {phase.url && (
                  <span className="lc-acct-url">
                    Browser did not open?{" "}
                    <button type="button" className="lc-acct-link" onClick={() => copy(phase.url!)} data-testid="account-sign-in-copy">
                      <CopySwap copied={linkCopy.copied} swapClass={linkCopy.swapClass} idle="Copy the sign-in link" />
                    </button>
                  </span>
                )}
              </div>
            ) : (
              <button type="button" className="lc-sb-popover-item" data-testid="account-sign-in" onClick={signIn}>
                <LogIn size={14} aria-hidden /> Sign in to another account…<span className="lc-sb-popover-k">browser</span>
              </button>
            )}
            {phase.kind === "error" && (
              <div className="lc-acct-err" role="alert" data-testid="account-sign-in-error">
                {phase.text}
              </div>
            )}
            <div className="lc-acct-note">{SWITCH_NOTE}</div>
          </div>,
          document.body,
        )}
    </>
  );
}
