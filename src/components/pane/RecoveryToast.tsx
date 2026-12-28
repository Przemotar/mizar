// T350: the recovery card a pane shows when its session failed or ended (Restart, Close pane, Resume,
// the refusal overrides). B643 part 2: moved out of PaneShell.tsx unchanged.

import { CirclePause, TriangleAlert, X } from "lucide-react";
import { Note, NoteButton } from "../ui/Note";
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
  const wentElsewhere = !kind && (endedOutside || endedResumable);
  const note = errorMessage ? null : endedOutside ? `It goes on ${endedWhere ?? "elsewhere"}. Resume continues it here.` : endedResumable ? "Claude Code exited. Resume continues the conversation here." : null;
  return (
    <Note
      className={enter ? "is-tall lc-recovery lc-enter-card" : "is-tall lc-recovery"}
      tone={kind === "idle" ? "warn" : wentElsewhere ? undefined : "trouble"}
      icon={wentElsewhere ? <CirclePause size={15} aria-hidden /> : <TriangleAlert size={15} aria-hidden />}
      data-refusal-kind={kind ?? (endedOutside ? "outside" : "crash")}
      data-testid="refusal-banner"
      acts={
        <>
          {/* a refusal over a session that lives elsewhere: going on is a risk taken knowingly; over one that works there is no button */}
          {canOverride ? (
            <NoteButton onClick={onSpawnAnyway} title={kind === "idle" ? "Resume here anyway — the other window's process is still alive and the transcript will diverge" : "Spawn anyway — two sessions will write to the same checkout"}>
              {kind === "idle" ? "Resume here anyway" : "Spawn anyway (override)"}
            </NoteButton>
          ) : kind === "busy" || gone ? null : kind === "missing" ? (
            <>
              <NoteButton data-testid="missing-dir-pick" onClick={onPickFolder} title="Point this project at another folder and start the session there">Pick another folder…</NoteButton>
              <NoteButton data-testid="missing-dir-remove" data-danger="" onClick={onRemoveProject} title={`Take this project off ${PRODUCT}'s list (nothing on disk is touched)`}>Remove from the list</NoteButton>
            </>
          ) : endedOutside || (status === "ended" && endedResumable) ? (
            <NoteButton main data-testid="ended-outside-resume" onClick={onResume} title="Continue this session here (claude --resume)">Resume</NoteButton>
          ) : (
            <NoteButton main data-testid="error-restart" onClick={onRestart}>Restart</NoteButton>
          )}
          <NoteButton onClick={onClose}>Close pane</NoteButton>
          <button type="button" aria-label="Hide" title={status === "ended" ? "Hide (the session stays ended)" : "Hide (session stays in error state)"} onClick={onDismiss}>
            <X size={14} aria-hidden />
          </button>
        </>
      }
    >
      <span className="head">{headline}</span>
      {errorMessage && <span className={kind || gone ? "text" : "text is-raw"} title={errorMessage}>{errorMessage}</span>}
      {note && <span className="text" data-testid={endedOutside ? "ended-outside-note" : "ended-resumable-note"}>{note}</span>}
    </Note>
  );
}
