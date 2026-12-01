// T1889 (s852, owner 15:01: "shouldn't a scheduled wakeup have its own UI, showing when it fires
// and what will happen?") - the pane header chip and the sidebar badge.
//
// The chip reads the session's own transcript (the newest ScheduleWakeup and its fate) and does
// the clock work in `wakeupView`. It never creates or cancels a wakeup: the session's model owns it.

import { AlarmClock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { sessionWakeup, wakeupView, type WakeupTurn, type WakeupView } from "@/lib/wakeup";
import { useWakeupStore } from "@/stores/wakeupStore";
import { derivePaneState, usePaneActivityStore, type PaneActivity } from "@/stores/paneActivityStore";
import { onSessionChange } from "@/lib/session-change";

const PROMPT_PREVIEW_CHARS = 240;

/** Re-render on a clock tick so the countdown moves. */
function useNow(periodMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), periodMs);
    return () => window.clearInterval(id);
  }, [periodMs]);
  return now;
}

/** B374: the pane's turn, so a wakeup due while a turn runs reads as due, not missed. */
function turnOf(a: PaneActivity | undefined, now: number): WakeupTurn {
  return { open: derivePaneState("ready", a, now) === "busy", lastEndMs: a?.lastEndTurnTs ?? 0 };
}

function chipTitle(v: WakeupView): string {
  const when =
    v.status === "missed"
      ? `was due at ${v.time}; no turn started, so the session was not alive to run it`
      : v.status === "due"
        ? `was due at ${v.time}; Claude Code runs it once the current turn ends`
        : `fires at ${v.time} (in ${v.countdown})`;
  return `Scheduled wakeup ${when}${v.coldCache ? " · the cache will be cold (more than 1 h after the last model call)" : ""}. Click for the reason and the prompt.`;
}

const chipStyle = (v: WakeupView): React.CSSProperties => ({
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "0 6px",
  height: 20,
  borderRadius: 4,
  border: `1px solid ${v.status === "missed" || v.coldCache ? "var(--lc-warning)" : "var(--border)"}`,
  background: "transparent",
  color: v.status === "missed" ? "var(--lc-warning)" : "var(--fg-secondary)",
  fontSize: 11,
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  cursor: "pointer",
  flexShrink: 0,
});

/** Pane header: reads this session's transcript on change, publishes to the store, draws the chip. */
export function WakeupChip({ sessionId, workingDir, tabId }: { sessionId: string; workingDir: string; tabId: string }) {
  const facts = useWakeupStore((s) => s.bySession[sessionId]);
  const activity = usePaneActivityStore((s) => s.byTab[tabId]);
  const now = useNow(15_000);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const boxRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const read = () => {
      void sessionWakeup(workingDir, sessionId)
        .then((f) => {
          if (!cancelled) useWakeupStore.getState().set(sessionId, f ?? null);
        })
        .catch(() => {});
    };
    // Perf A: read now and when the session's transcript changes, never on a clock (a change held
    // while the window is hidden is read when it shows).
    read();
    // it reads the whole transcript: at most every 30 s while the session keeps writing (the old beat)
    const stop = onSessionChange(sessionId, read, { minGapMs: 30_000 });
    return () => {
      cancelled = true;
      stop();
    };
  }, [sessionId, workingDir]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const v = wakeupView(facts, now, turnOf(activity, now));
  if (!v) return null;
  const prompt = v.prompt ?? "";
  const cut = !all && prompt.length > PROMPT_PREVIEW_CHARS;
  return (
    <span ref={boxRef} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        data-testid="wakeup-chip"
        data-status={v.status}
        data-cold={v.coldCache ? "1" : "0"}
        aria-expanded={open}
        className="lc-wakeup-chip"
        title={chipTitle(v)}
        onClick={() => setOpen((o) => !o)}
        style={chipStyle(v)}
      >
        <AlarmClock size={12} aria-hidden />
        {/* B414: a narrow header drops the fire time first, then the countdown (shell.css); the
            title keeps both. */}
        <span className="lc-wk-text">
          <span className="lc-wk-time">{v.time} · </span>
          <span className="lc-wk-cd">{v.countdown}</span>
        </span>
      </button>
      {open && (
        <div
          data-testid="wakeup-popover"
          role="dialog"
          aria-label="Scheduled wakeup"
          style={{
            position: "absolute",
            top: 24,
            left: 0,
            zIndex: 40,
            width: 340,
            padding: "8px 10px",
            background: "var(--bg-elevated)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            boxShadow: "var(--shadow-chip)",
            fontSize: 12,
            color: "var(--fg-secondary)",
            whiteSpace: "normal",
            cursor: "default",
          }}
        >
          <div style={{ color: "var(--fg-primary)", fontWeight: 590, marginBottom: 4 }}>
            {v.status === "missed"
              ? `Missed: was due at ${v.time}`
              : v.status === "due"
                ? `Due at ${v.time}: runs once this turn ends`
                : `Wakes at ${v.time}, in ${v.countdown}`}
          </div>
          {v.status === "missed" && (
            <div style={{ color: "var(--lc-warning)", marginBottom: 4 }}>No turn started after its time: the session was not alive to run it.</div>
          )}
          {v.coldCache && (
            <div style={{ color: "var(--lc-warning)", marginBottom: 4 }}>
              The cache will be cold: it fires more than 1 h after the session's last model call.
            </div>
          )}
          <div style={{ color: "var(--fg-muted)", fontSize: 11, marginTop: 6 }}>Why</div>
          <div>{v.reason ?? "unknown (the call gave no reason)"}</div>
          <div style={{ color: "var(--fg-muted)", fontSize: 11, marginTop: 6 }}>What it will run</div>
          <div data-testid="wakeup-prompt" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: all ? 240 : undefined, overflowY: all ? "auto" : undefined }}>
            {prompt ? (cut ? `${prompt.slice(0, PROMPT_PREVIEW_CHARS)}…` : prompt) : "unknown (the call gave no prompt)"}
          </div>
          {prompt.length > PROMPT_PREVIEW_CHARS && (
            <button
              type="button"
              data-testid="wakeup-show-all"
              onClick={() => setAll((a) => !a)}
              style={{ marginTop: 4, background: "transparent", border: "none", padding: 0, color: "var(--accent)", cursor: "pointer", font: "inherit" }}
            >
              {all ? "show less" : "show all"}
            </button>
          )}
        </div>
      )}
    </span>
  );
}

/** Sidebar project row: the soonest wakeup among the project's open sessions, read-only. */
export function WakeupBadge({ sessions }: { sessions: { sessionId: string; tabId: string }[] }) {
  const bySession = useWakeupStore((s) => s.bySession);
  const byTab = usePaneActivityStore((s) => s.byTab);
  const now = useNow(15_000);
  const views = sessions
    .map((x) => wakeupView(bySession[x.sessionId], now, turnOf(byTab[x.tabId], now)))
    .filter((v): v is WakeupView => v !== null);
  if (views.length === 0) return null;
  const v = views.sort((a, b) => a.fireAtMs - b.fireAtMs)[0]!;
  return (
    <span
      data-testid="wakeup-badge"
      title={chipTitle(v).replace(" Click for the reason and the prompt.", " Open the session for the reason and the prompt.")}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        fontSize: 11,
        fontVariantNumeric: "tabular-nums",
        color: v.status === "missed" || v.coldCache ? "var(--lc-warning)" : "var(--fg-muted)",
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      <AlarmClock size={11} aria-hidden />
      {v.status === "missed" ? `${v.time} missed` : v.time}
    </span>
  );
}
