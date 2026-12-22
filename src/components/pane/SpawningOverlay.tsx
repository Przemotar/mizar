// s804 (user-reported) — the whole-pane blocker shown while a session is still being created.
//
// WHAT WAS WRONG. Launching an agent into a worktree does two slow things before there is anything
// to talk to: `git worktree add` against a large checkout, then the session spawn. Through both,
// the pane rendered its normal empty transcript with a live-looking input box, and the ONLY sign
// that anything was happening was a "⎇ creating…" suffix in the tab label. A window that looks
// ready but silently swallows what you type is worse than one that says it is busy.
//
// So: cover the pane, name the step and count the seconds. The box under it has the keyboard (B866); what
// is typed stays there, and an Enter goes out by itself once the session is up (B906).
//
// B183 (22): a step that finishes while the overlay shows pops its check (240 ms); when the session
// is up the overlay fades out (120 ms, `usePresence` in PaneShell) and lets every click and key
// through from the first frame of the fade. Motion Off: the overlay goes in one frame, as before.
import { useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import { useLiveChange } from "@/lib/use-live-change";

type Phase = "worktree" | "setup" | "session";

interface Props {
  /** Which step is running. `undefined` = a plain spawn with no worktree stage to narrate. */
  phase?: Phase;
  /** ms timestamp the spawn began; drives the elapsed counter. */
  startedAt?: number;
  /** Re-rendered by the parent's existing 750 ms tick — passed in so this adds no second timer. */
  now: number;
  /** B183 (22): the overlay is fading out - "ready" (every step done) or "failed" (as it stood). It
   *  keeps the last phase and start it showed, and blocks nothing. */
  leaving?: "ready" | "failed";
  /** B634: the project's worktree setup command: its output so far, and why it failed. Present = the
   *  setup is one of the steps. */
  setup?: { lines: string[]; failure: string | null };
  /** B634: his choice on a failed setup. */
  onSetupChoice?: (choice: "start" | "remove") => void;
}

/** The last phase and start shown while open, so a fading overlay keeps its words. */
function useHeld(phase: Phase | undefined, startedAt: number | undefined, leaving: boolean) {
  const [held, setHeld] = useState({ phase, startedAt });
  if (!leaving && (held.phase !== phase || held.startedAt !== startedAt)) setHeld({ phase, startedAt });
  return leaving ? held : { phase, startedAt };
}

const STEPS: { key: Phase; label: string; note: string }[] = [
  {
    key: "worktree",
    label: "Creating the worktree",
    note: "git worktree add — a large checkout takes a while",
  },
  // B634: only when the project has a setup command
  { key: "setup", label: "Running the setup command", note: "this project's worktree setup" },
  { key: "session", label: "Starting the session", note: "launching claude in the new directory" },
];

export function SpawningOverlay({ phase: livePhase, startedAt: liveStart, now, leaving, setup, onSetupChoice }: Props) {
  const { phase, startedAt } = useHeld(livePhase, liveStart, !!leaving);
  const steps = setup || phase === "setup" ? STEPS : STEPS.filter((st) => st.key !== "setup");
  const failed = phase === "setup" ? setup?.failure ?? null : null;
  const elapsed = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : null;
  // With no phase there is only one honest thing to say: it is starting. Ready: every step is done.
  const activeIndex = !phase ? -1 : leaving === "ready" ? steps.length : steps.findIndex((s) => s.key === phase);
  // B183 (22): a step finished while shown - its check (the one before the active step) pops.
  const finished = useLiveChange(activeIndex, (prev, next) => prev >= 0 && next > prev);
  const popIndex = finished.live ? activeIndex - 1 : -1;
  const title = failed ? "The setup command failed" : phase ? steps[Math.min(activeIndex, steps.length - 1)]?.label : "Starting the session";

  return (
    <div
      // Sits above the transcript AND the input row, so a click or a keystroke aimed at the pane
      // lands here instead of on a session that does not exist yet. Leaving, it blocks nothing.
      data-testid="spawning-overlay"
      data-leaving={leaving}
      className={leaving ? "lc-spawn-leaving" : undefined}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 40,
        background: "var(--bg-base)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 14,
        cursor: leaving ? "auto" : "wait",
        pointerEvents: leaving ? "none" : undefined,
      }}
      aria-busy={leaving ? undefined : "true"}
      aria-hidden={leaving ? true : undefined}
      aria-live="polite"
    >
      {!failed && (
      <div
        style={{
          width: 22,
          height: 22,
          borderRadius: "50%",
          border: "2px solid var(--border)",
          borderTopColor: "var(--fg-secondary)",
          animation: "lc-spin 800ms linear infinite",
        }}
      />
      )}
      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: 14, color: "var(--fg-primary)", fontWeight: 590 }}>
          {title}
        </div>
        <div style={{ fontSize: 12, color: "var(--fg-muted)", marginTop: 4 }}>
          {failed ?? "You can type already: your message is kept, and Enter sends it once the session is ready."}
          {!failed && elapsed !== null && ` · ${elapsed}s`}
        </div>
      </div>

      {phase && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4, minWidth: 260 }}>
          {steps.map((step, i) => {
            const done = i < activeIndex;
            const active = i === activeIndex;
            return (
              <div
                key={step.key}
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: 8,
                  fontSize: 12,
                  color: active
                    ? "var(--fg-secondary)"
                    : done
                      ? "var(--fg-muted)"
                      : "var(--fg-muted)",
                  opacity: done || active ? 1 : 0.45,
                }}
              >
                <span
                  aria-hidden
                  key={i === popIndex ? `pop-${finished.stamp}` : "mark"}
                  className={i === popIndex ? "lc-spawn-pop" : undefined}
                  data-testid={done ? "spawn-step-done" : undefined}
                  style={{
                    fontFamily: "var(--font-mono)",
                    color: done
                      ? "var(--lc-diff-added-fg)"
                      : active
                        ? "var(--chip-on)"
                        : "var(--fg-muted)",
                  }}
                >
                  {done ? <Check size={12} aria-hidden /> : active ? <ChevronRight size={12} aria-hidden /> : "·"}
                </span>
                <span>{step.label}</span>
                <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--fg-muted)" }}>
                  {active ? step.note : ""}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {/* B634: the setup command's latest output; when it failed, his choice */}
      {phase === "setup" && setup && setup.lines.length > 0 && (
        <pre
          data-testid="spawn-setup-lines"
          style={{
            margin: 0, width: "min(560px, 90%)", maxHeight: 160, overflow: "hidden", padding: "8px 10px",
            border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-surface)",
            font: "11px/1.5 var(--font-mono)", color: "var(--fg-secondary)", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
          }}
        >
          {setup.lines.join("\n")}
        </pre>
      )}
      {failed && onSetupChoice && (
        <div style={{ display: "flex", gap: 8, cursor: "auto" }}>
          <button type="button" className="btn-ghost" data-testid="spawn-setup-remove" onClick={() => onSetupChoice("remove")}>
            Remove the worktree
          </button>
          <button type="button" className="btn-primary" data-testid="spawn-setup-start" onClick={() => onSetupChoice("start")}>
            Start the session anyway
          </button>
        </div>
      )}
    </div>
  );
}
