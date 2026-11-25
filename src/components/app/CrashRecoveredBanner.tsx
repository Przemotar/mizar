// B609 (report 2026-11-24-1502, his ask "collect crashes and errors and report them"; B428: no
// telemetry): after the window's view crashed and came back (the page reloaded, or the app was
// restarted after the dead-view question), say so once in a row under the top bar and offer a
// report with the words filled in. The report carries the log's last lines, the recovery's own
// line among them; nothing leaves the machine unless he sends it. The note is Rust's
// (`crash_note.rs`), taken once at start: dismissed or reported, it does not come back.

import { useEffect, useState } from "react";
import { shellFlagRef } from "@/lib/shell-flags";
import { takeCrashNote, type CrashNote } from "@/lib/tauri";
import { openReport } from "@/lib/report-events";
import { clockOf } from "@/lib/session-changes";

/** The row's words and the report's prefilled words for one note. */
export function crashNoteText(note: CrashNote): { row: string; report: string } {
  const at = clockOf(note.at) || "earlier";
  const part = note.failure === "browser" ? "the web view's browser process" : "the web view's page process";
  const back = note.action === "reload" ? "Mizar reloaded the view" : "Mizar was restarted";
  return {
    row: `The window's view crashed at ${at} (${part} ended); ${back}. Sessions kept running.`,
    report: `The window's view crashed at ${at} (${part} ended); ${back}. What I was doing just before:`,
  };
}

export function CrashRecoveredBanner() {
  const [note, setNote] = useState<CrashNote | null>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => takeCrashNote())
      .then((n) => live && setNote(n ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (!note) return null;
  const text = crashNoteText(note);
  return (
    <div className="lc-cc-version-banner" ref={shellFlagRef("data-has-banner")} role="status" data-testid="crash-recovered-banner">
      <span>{text.row}</span>
      <button
        type="button"
        className="lc-app-bar-btn"
        data-testid="crash-recovered-report"
        onClick={() => {
          setNote(null);
          openReport(null, text.report);
        }}
      >
        Report this crash
      </button>
      <button type="button" className="lc-app-bar-btn" onClick={() => setNote(null)}>
        Dismiss
      </button>
    </div>
  );
}
