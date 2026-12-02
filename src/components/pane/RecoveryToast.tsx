// T350: the recovery card a pane shows when its session failed or ended (Restart, Close pane, Resume,
// the refusal overrides). B643 part 2: moved out of PaneShell.tsx unchanged.

import { X } from "lucide-react";
import { useLiveChange } from "@/lib/use-live-change";
import { PRODUCT } from "@/lib/product";
import { ENDED_OUTSIDE_TITLE } from "@/lib/session-end";
import { classifyRefusal } from "@/lib/refusal";

interface RecoveryToastProps {
  status: "spawning" | "ready" | "ended" | "error";
  /** B417: the session went on elsewhere: "Session ended outside Mizar" and Resume, not a crash. */
  endedOutside?: boolean;
  /** B461: where it went, when that is known. */
  endedWhere?: string;
  /** B513: Claude Code exited here on a session with a transcript: Resume continues it. */
  endedResumable?: boolean;
  onResume?: () => void;
  errorMessage?: string;
  /** T1411: the spawn was REFUSED because the checkout has a live session (not a crash). */
  occupied?: boolean;
  onSpawnAnyway?: () => void;
  /** B25: the project's folder is gone - take the project off the list. */
  onRemoveProject?: () => void;
  /** B25: point the project at another folder and start again. */
  onPickFolder?: () => void;
  onRestart: () => void;
  onClose: () => void;
  onDismiss: () => void;
  /** B183 (21): the card arrived LIVE - it glides into place like an asking card (240 ms). */
  enter?: boolean;
}

/**
 * B183 (21): true for a moment after the recovery card appears while the pane is showing (a session
 * that fails or ends in front of him). A pane mounted on an ended session (a restore, a remount, a
 * pane back from the dock) gets false: the card is simply there. Off under Motion Off.
 */
export function useRecoveryArrival(show: boolean): boolean {
  return useLiveChange(show, (prev, next) => !prev && next).live;
}

/** T350: the recovery toast when status = error / ended: Restart, Close pane, Dismiss. Exported for
 *  the T1411 override button's component test (the e2e gate depends on its label). */
/** B781 (the Mac pass 2.12): a restored pane whose project is no longer in the list failed with
 *  the backend's bare "unknown agent: <id>". The project's id, or null for any other message. Pure. */
function goneProject(message: string | null | undefined): string | null {
  const m = /^unknown agent: (.+)$/.exec((message ?? "").trim());
  return m ? m[1] : null;
}

export function RecoveryToast({
  status,
  endedOutside = false,
  endedWhere,
  endedResumable = false,
  onResume,
  errorMessage,
  occupied,
  onSpawnAnyway,
  onRemoveProject,
  onPickFolder,
  onRestart,
  onClose,
  onDismiss,
  enter = false,
}: RecoveryToastProps) {
  // One source of truth: the prefix the backend put on the message. `occupied` stays as the legacy
  // caller flag (a refusal whose text the caller already classified).
  const gone = status === "error" ? goneProject(errorMessage) : null;
  if (gone) errorMessage = `"${gone}" is no longer in your projects, so this pane cannot start. Close it, or add the project again.`;
  const kind = classifyRefusal(errorMessage) ?? (occupied ? "override" : null);
  const canOverride = kind === "idle" || kind === "override";
  // s830: a WARNING (his informed risk) is amber, a hard refusal red.
  const accent = kind === "idle" ? "var(--recovery-warn)" : "var(--recovery-refused)";
  // B417: a session that went on elsewhere failed at nothing - a plain frame, not the red one.
  const accentSoft =
    kind === "idle" ? "var(--recovery-warn-soft)" : (endedOutside || endedResumable) && !kind ? "var(--border)" : "var(--recovery-refused-soft)";
  // Button text needs more lightness than the border to stay legible on the elevated background.
  const accentText = kind === "idle" ? "var(--recovery-warn-text)" : "var(--recovery-refused-text)";
  const headline =
    kind === "busy"
      ? "Session is working in another window"
      : kind === "idle"
        ? "Session open in another window — waiting for your reply"
        : kind === "override"
          ? "Refused — this checkout is already in use"
          : kind === "missing"
            ? "This project's folder does not exist"
            : endedOutside
            ? ENDED_OUTSIDE_TITLE
            : gone
            ? "This project was removed"
            : status === "error"
            ? "Session failed to start"
            : "Session ended";
  return (
    <div
      data-refusal-kind={kind ?? (endedOutside ? "outside" : "crash")}
      data-testid="refusal-banner"
      // B183 (21): B's card only - the glide, no red light layer (the red frame and the words say it).
      className={enter ? "lc-enter-card" : undefined}
      style={{
        // T1751: an in-flow row between transcript and composer (absolutely positioned, it covered
        // the text being scrolled to).
        position: "relative",
        margin: "0 12px 8px",
        background: "var(--bg-elevated)",
        border: `1px solid ${accentSoft}`,
        borderRadius: 8,
        padding: "12px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 590, color: "var(--fg-primary)" }}>
            {headline}
          </div>
          {errorMessage && (
            <div
              style={{
                fontSize: 11,
                color: "var(--fg-muted)",
                marginTop: 2,
                fontFamily: "var(--font-mono)",
                // T1411: an occupancy refusal must be READ (the occupant's id and idle time decide).
                ...(kind
                  ? { whiteSpace: "pre-wrap" as const, lineHeight: 1.45 }
                  : {
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap" as const,
                    }),
              }}
              title={errorMessage}
            >
              {errorMessage}
            </div>
          )}
          {!endedOutside && endedResumable && !errorMessage && (
            <div data-testid="ended-resumable-note" style={{ fontSize: 12, color: "var(--fg-muted)", marginTop: 2 }}>
              Claude Code exited. Resume continues the conversation here.
            </div>
          )}
          {endedOutside && !errorMessage && (
            <div data-testid="ended-outside-note" style={{ fontSize: 12, color: "var(--fg-muted)", marginTop: 2 }}>
              {`It goes on ${endedWhere ?? "elsewhere"}. Resume continues it here.`}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          title={status === "ended" ? "Hide (the session stays ended)" : "Hide (session stays in error state)"}
          style={{
            background: "transparent",
            border: "none",
            color: "var(--fg-muted)",
            cursor: "pointer",
            fontSize: 14,
            lineHeight: 1,
            padding: 4,
          }}
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {/* T1411: on an occupancy refusal the only action is a knowing override, styled as the risk.
            T1741: BUSY gets no button (answer it there, or close this pane). */}
        {canOverride ? (
          <button
            type="button"
            onClick={onSpawnAnyway}
            title={
              kind === "idle"
                ? "Resume here anyway — the other window's process is still alive and the transcript will diverge"
                : "Spawn anyway — two sessions will write to the same checkout"
            }
            style={{
              background: "transparent",
              border: `1px solid ${accent}`,
              borderRadius: 4,
              padding: "5px 14px",
              fontSize: 12,
              fontWeight: 500,
              color: accentText,
              cursor: "pointer",
            }}
          >
            {kind === "idle" ? "Resume here anyway" : "Spawn anyway (override)"}
          </button>
        ) : kind === "busy" ? null : kind === "missing" ? (
          // B25: Restart would be refused again: take the project off the list, or point it at the new folder.
          <>
            <button
              type="button"
              data-testid="missing-dir-remove"
              onClick={onRemoveProject}
              title={`Take this project off ${PRODUCT}'s list (nothing on disk is touched)`}
              style={{
                // audit pick 3 (2026-11-20): a destructive action is red (B188), amber means "needs you"
                background: "var(--lc-danger-fill)",
                border: "none",
                borderRadius: 4,
                padding: "5px 14px",
                fontSize: 12,
                fontWeight: 500,
                color: "var(--fg-on-danger)",
                cursor: "pointer",
              }}
            >
              Remove from the list
            </button>
            <button
              type="button"
              data-testid="missing-dir-pick"
              onClick={onPickFolder}
              title="Point this project at another folder and start the session there"
              style={{
                background: "transparent",
                border: "1px solid var(--border)",
                borderRadius: 4,
                padding: "5px 12px",
                fontSize: 12,
                color: "var(--fg-secondary)",
                cursor: "pointer",
              }}
            >
              Pick another folder…
            </button>
          </>
        ) : endedOutside || (status === "ended" && endedResumable) ? (
          <button
            type="button"
            data-testid="ended-outside-resume"
            onClick={onResume}
            title="Continue this session here (claude --resume)"
            // B155 review: neutral, like Restart - nothing here waits for his answer.
            style={{
              background: "var(--fg-primary)",
              border: "none",
              borderRadius: 4,
              padding: "5px 14px",
              fontSize: 12,
              fontWeight: 500,
              color: "var(--bg-base)",
              cursor: "pointer",
            }}
          >
            Resume
          </button>
        ) : gone ? null : (
          <button
            type="button"
            data-testid="error-restart"
            onClick={onRestart}
            // B155 review: neutral, like the send button - amber is reserved for "needs you".
            style={{
              background: "var(--fg-primary)",
              border: "none",
              borderRadius: 4,
              padding: "5px 14px",
              fontSize: 12,
              fontWeight: 500,
              color: "var(--bg-base)",
              cursor: "pointer",
            }}
          >
            Restart
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          style={{
            background: "transparent",
            border: "1px solid var(--border)",
            borderRadius: 4,
            padding: "5px 12px",
            fontSize: 12,
            color: "var(--fg-secondary)",
            cursor: "pointer",
          }}
        >
          Close pane
        </button>
      </div>
    </div>
  );
}
