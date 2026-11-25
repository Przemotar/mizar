import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { askBeforeInterrupting } from "@/lib/interrupt-guard";
import { useIdleWaitStore } from "@/stores/idleWaitStore";
import { PRODUCT } from "@/lib/product";

/** Rust `PtyHostStatus` (`pty_host_status`). */
interface PtyHostStatus {
  detached: boolean;
  degraded: boolean;
  /** Windows + the host exe beside the launcher + a job that lets a child break away. */
  host_available?: boolean;
}

/** `offer` = the banner's action; `enabled` = written, waiting for a restart; `failed` = the write
 *  was refused (the reason is shown). */
type Step = "offer" | "enabled" | "failed";

/**
 * T1818 / D-396 — once per launch, on a machine where sessions are the launcher's own children
 * (the direct PTY host: a Windows install where the session host cannot run or `pty_host: direct`
 * is set, and any other host without tmux), say so: closing
 * or updating the launcher ends them. Dismissible, never re-shown in the same run, and silent
 * when the host is detached or the status cannot be read (no claim without evidence).
 *
 * Owner s849 13:22: he did not know what the banner meant or how to clear it. Where the session
 * host can run, the banner now carries its fix: "Enable session host" writes `pty_host: host` to
 * the launcher's own config, then offers the Restart that makes it take effect (asking first when
 * a session is working, the T1818 wait / interrupt question).
 *
 * T1841 (owner s849 13:31): it is a thin TOP-BAR chip now, not a full-width row — a row taken from
 * every pane's height, every launch, for a fact that does not change. The chip opens the note.
 */
export function DirectHostBanner() {
  const [show, setShow] = useState(false);
  const [canHost, setCanHost] = useState(false);
  const [step, setStep] = useState<Step>("offer");
  const [error, setError] = useState("");
  const [why, setWhy] = useState(false);
  const [open, setOpen] = useState(false);

  const [dismissed, setDismissed] = useState(false);
  // B237 (owner 2026-10-18, a screenshot: "why don't sessions survive closing the launcher on
  // Windows?"): they did - every session of the day ran in a session host - but the note was read
  // once at start, when a build had the host exe renamed aside, and the launcher had run for two
  // days since. The status is read again on window focus and every minute, and the chip goes as soon
  // as a detached host is in effect.
  useEffect(() => {
    let cancelled = false;
    const check = () =>
      invoke<PtyHostStatus>("pty_host_status")
        .then((s) => {
          if (cancelled) return;
          setShow(!s.detached);
          setCanHost(s.host_available === true);
        })
        .catch(() => {});
    void check();
    const id = window.setInterval(() => void check(), 60_000);
    window.addEventListener("focus", check);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      window.removeEventListener("focus", check);
    };
  }, []);

  const enable = async () => {
    try {
      await invoke<string>("enable_session_host");
      setStep("enabled");
    } catch (err) {
      setError(String(err));
      setStep("failed");
    }
  };

  const restart = async () => {
    const choice = await askBeforeInterrupting("restart");
    if (choice === "cancel") return;
    if (choice === "wait" && !(await useIdleWaitStore.getState().waitForIdle("restart"))) return;
    await invoke("restart_launcher").catch((err) => {
      setError(String(err));
      setStep("failed");
    });
  };

  if (!show || dismissed) return null;
  return (
    <span className="lc-host-chip-anchor" data-testid="direct-host-banner">
      <button
        type="button"
        className="lc-host-chip"
        data-testid="direct-host-chip"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={`Sessions on this machine end when ${PRODUCT} closes or updates. Click for details.`}
      >
        {step === "enabled" ? "Session host: restart to apply" : `Sessions end with ${PRODUCT}`}
      </button>
      {open && (
        <div className="lc-host-banner" role="status" data-testid="direct-host-popover">
          <span>
            {step === "enabled"
              ? "Session host enabled. Takes effect for new sessions after a restart."
              : step === "failed"
                ? `Could not enable the session host: ${error}`
                : `On this system sessions do not survive closing ${PRODUCT}: an update or closing the window ends them. You are asked first when one is working.`}
            {why && step === "offer" && (
              <span className="lc-host-banner-why" data-testid="direct-host-why">
                {" "}
                With the session host on, each session runs in its own background process, so closing or
                updating {PRODUCT} only detaches from it.
              </span>
            )}
          </span>
          <span className="lc-host-banner-actions">
            {canHost && step === "offer" && (
              <>
                <button type="button" className="lc-app-bar-btn" onClick={() => setWhy((v) => !v)} aria-expanded={why}>
                  Why?
                </button>
                <button type="button" className="lc-app-bar-btn" onClick={() => void enable()}>
                  Enable session host
                </button>
              </>
            )}
            {step === "enabled" && (
              <button type="button" className="lc-app-bar-btn" onClick={() => void restart()}>
                Restart
              </button>
            )}
            <button type="button" className="lc-app-bar-btn" onClick={() => setDismissed(true)}>
              Dismiss
            </button>
          </span>
        </div>
      )}
    </span>
  );
}
