// T328 session 119 polish iter 3b: /resume picker modal.
// Lists past sessions for an agent's working_dir; a click spawns a new tab
// with `--resume <uuid>`. I0041: opened only through openResumePicker (/resume, the title chevron, the project menu).
//

import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Eye, GitBranch, Search } from "lucide-react";
import { useTabsStore } from "@/stores/tabsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import {
  listResumableSessions,
  probeSessionLiveness,
  resumeSessionStats,
  type ResumeSession,
  type ResumeStats,
  type SessionLiveness,
} from "@/lib/tauri";
import { probeFailedVerdict, resumeGate, resumeRiskMessage } from "@/lib/resume-gate";
import { chooseInApp } from "@/stores/confirmStore";
import { resumeMatches, resumeMetaLine, resumeRowTitle } from "@/lib/resume-rows";
import { ResumeViewer } from "./ResumeViewer";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { CopySwap } from "../ui/CopySwap";
import { useCopied } from "@/lib/use-copied";
import { formatShortcut } from "@/lib/platform-keys";

export const openResumePicker = (agentId: string, tabId?: string) => window.dispatchEvent(new CustomEvent("lc-open-resume-picker", { detail: { agentId, tabId } }));

/** B183 (12): a row's session-id copy; the icon turns into a popping check (the B103 morph). */
function CopyIdButton({ id }: { id: string }) {
  const c = useCopied();
  return (
    <button
      type="button"
      className="lc-icon-btn"
      aria-label={c.copied ? "Copied" : "Copy the session id"}
      title={`Copy the session id (${id})`}
      onClick={() => void navigator.clipboard?.writeText(id).then(c.flash, () => {})}
    >
      <CopySwap copied={c.copied} swapClass={c.swapClass} iconOnly size={13} idle={<Copy size={13} aria-hidden />} />
    </button>
  );
}

interface Props {
  agentId: string;
  /** The tab /resume was fired from — closeTab after a successful resume. Absent (MZ-4 2b: the
   *  pane header's chevron, the project's menu): the resumed session opens in a new pane and no pane
   *  is closed. */
  triggerTabId?: string;
  onClose: () => void;
}

export function ResumeModal({ agentId, triggerTabId, onClose }: Props) {
  const agent = useAgentsStore((s) => s.agents.find((a) => a.id === agentId));
  const closeTab = useTabsStore((s) => s.closeTab);
  const openTab = useTabsStore((s) => s.openTab);
  const [sessions, setSessions] = useState<ResumeSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [resuming, setResuming] = useState<string | null>(null);
  // T350 session 123: viewer state — the session the user clicked "Preview" on (s387: the whole
  // session, not just its UUID — worktree sessions need their own cwd to read the transcript).
  const [previewSession, setPreviewSession] = useState<ResumeSession | null>(null);

  // T1879: per-row turns · model · size · last message, read once the list is known.
  const [stats, setStats] = useState<Map<string, ResumeStats>>(() => new Map());
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!agent) return;
    setLoading(true);
    setError(null);
    listResumableSessions(agent.working_dir)
      .then((s) => setSessions(s))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [agent]);

  useEffect(() => {
    if (!agent || !sessions || sessions.length === 0) return;
    let cancelled = false;
    void Promise.resolve()
      .then(() => resumeSessionStats(sessions.map((x) => [x.cwd ?? agent.working_dir, x.uuid] as [string, string])))
      .then((list) => {
        if (!cancelled) setStats(new Map((Array.isArray(list) ? list : []).map((r) => [r.uuid, r])));
      })
      .catch(() => {}); // no stats = rows without the meta figures, never zeros
    return () => {
      cancelled = true;
    };
  }, [agent, sessions]);

  const shown = useMemo(
    () => (sessions ?? []).filter((s) => resumeMatches(s, stats.get(s.uuid), query)),
    [sessions, stats, query],
  );
  const now = Date.now();

  const handleResume = async (s: ResumeSession) => {
    // T1823: this path never asked whether the session was running elsewhere. Same gate as the
    // sidebar list: an own tab is focused, a live or UNKNOWN verdict asks before a second process.
    setResuming(s.uuid); // B845: the row answers the click at once; the look takes a moment
    let verdict: SessionLiveness;
    try {
      verdict = await probeSessionLiveness(s.uuid);
    } catch (e) {
      verdict = probeFailedVerdict(e);
    }
    const ownTabId =
      useTabsStore.getState().tabs.find((t) => t.session?.session_id === s.uuid)?.tabId ?? null;
    const gate = resumeGate(verdict, ownTabId);
    if (gate.action === "focus") {
      useTabsStore.getState().setActive(gate.tabId);
      onClose();
      return;
    }
    if (gate.action === "ask") {
      setResuming(null);
      const choice = await chooseInApp(
        resumeRiskMessage(gate.verdict),
        [{ value: "resume", label: "Resume anyway" }],
        "Cancel",
      );
      if (choice !== "resume") return;
    }
    setResuming(s.uuid);
    try {
      // Close current tab + open fresh z resume_uuid override.
      // tabsStore.openTab passes the overrides to spawn_session, which will use --resume.
      // s387: a worktree session carries its own cwd — `claude --resume` finds the session by
      // the CURRENT cwd, so the spawn must start in that same worktree.
      if (triggerTabId) await closeTab(triggerTabId);
      try {
        // B337: the pane takes the title this row shows.
        await openTab(agentId, agent?.label ?? agentId, {
          resume_uuid: s.uuid,
          ...(s.cwd ? { working_dir_override: s.cwd } : {}),
        }, undefined, { title: s.ai_title });
      } catch (openErr) {
        // The trigger tab is already closed; a resume-spawn failure would otherwise leave the
        // user with ZERO tabs (s545). Best-effort restore a plain tab for the same agent so they
        // keep a working pane, then surface the original error.
        if (triggerTabId) {
          try {
            await openTab(agentId, agent?.label ?? agentId, {});
          } catch { /* best-effort restore */ }
        }
        throw openErr;
      }
      onClose();
    } catch (e) {
      console.error("[ResumeModal] resume failed", e);
      setError(`Resume failed: ${e instanceof Error ? e.message : String(e)}`);
      setResuming(null);
    }
  };

  // T1879 (owner s851 10:21) + visual audit r2 R1-R4: the shared dialog shell and head, a search
  // box (Ctrl+F), rows titled by the session's AI title or first real prompt with the last message
  // under it and "age · turns · model · size", the id only in the tooltip and a Copy action,
  // Preview as an icon button. Esc in the preview closes the preview only.
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Resume a previous session"
      closeOnEsc={!previewSession}
      panelTestId="resume-modal"
      panelStyle={{ width: 760, maxWidth: "94vw", height: 720, maxHeight: "80vh" }}
      onPanelKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
          e.preventDefault();
          searchRef.current?.focus();
        }
      }}
    >
      <DialogHeader title="Resume a previous session" onClose={onClose} closeLabel="Close resume" />
      <div className="lc-resume-tools">
        <div className="lc-resume-search">
          <Search size={13} aria-hidden />
          <input
            ref={searchRef}
            data-testid="resume-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search titles and messages (${formatShortcut("Mod+F")})`}
            aria-label="Search sessions"
            autoFocus
          />
        </div>
        <span className="lc-resume-where" title={agent?.working_dir ?? ""}>
          {agent?.label ?? agentId}
        </span>
      </div>

      <div className="lc-dialog-body" style={{ padding: "2px 0" }}>
        {loading && <div className="lc-resume-msg">Loading previous sessions…</div>}
        {error && <div className="lc-resume-msg is-error">{error}</div>}
        {!loading && !error && sessions && sessions.length === 0 && (
          <div className="lc-resume-msg">
            No saved sessions for this project yet. Claude Code saves one after the first message.
          </div>
        )}
        {!loading && !error && sessions && sessions.length > 0 && shown.length === 0 && (
          <div className="lc-resume-msg">No session matches “{query}”.</div>
        )}
        {!loading &&
          !error &&
          shown.map((s) => {
            const isResuming = resuming === s.uuid;
            const rowDisabled = resuming !== null;
            const st = stats.get(s.uuid);
            const title = resumeRowTitle(s);
            const last = st?.last_message && st.last_message !== title ? st.last_message : null;
            return (
              <div
                key={s.uuid}
                className="lc-resume-item"
                data-testid="resume-modal-row"
                data-session-id={s.uuid}
                data-resuming={isResuming ? "true" : undefined}
              >
                <button
                  type="button"
                  className="lc-resume-main"
                  onClick={() => void handleResume(s)}
                  disabled={rowDisabled}
                  title="Resume this session in a new pane (--resume)"
                >
                  <span className={title ? "t" : "t is-empty"} data-testid="resume-modal-title">
                    {title ?? "Empty session: no messages"}
                  </span>
                  {last && (
                    <span className="l" data-testid="resume-modal-last">
                      {last}
                    </span>
                  )}
                  <span className="m" data-testid="resume-modal-meta">
                    {isResuming ? "Resuming…" : resumeMetaLine(s, st, now)}
                    {s.cwd && (
                      <span className="wt" title={`Worktree session: resuming starts in ${s.cwd}`}>
                        <GitBranch size={11} aria-hidden /> worktree
                      </span>
                    )}
                  </span>
                </button>
                <span className="lc-resume-acts">
                  <button
                    type="button"
                    className="lc-icon-btn"
                    aria-label="Preview"
                    title="Preview the transcript (read-only) without opening a pane"
                    data-testid="resume-modal-preview"
                    disabled={rowDisabled}
                    onClick={() => setPreviewSession(s)}
                  >
                    <Eye size={14} aria-hidden />
                  </button>
                  <CopyIdButton id={s.uuid} />
                </span>
              </div>
            );
          })}
      </div>

      <footer className="lc-dialog-foot">
        <span className="grow">
          {sessions
            ? query
              ? `${shown.length} of ${sessions.length} sessions`
              : `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`
            : ""}
        </span>
        <span>Click a row to resume · Esc closes</span>
      </footer>
      {previewSession && agent?.working_dir && (
        <ResumeViewer
          workingDir={previewSession.cwd ?? agent.working_dir}
          uuid={previewSession.uuid}
          agentLabel={agent?.label ?? agentId}
          onResume={() => {
            const s = previewSession;
            setPreviewSession(null);
            void handleResume(s);
          }}
          onClose={() => setPreviewSession(null)}
        />
      )}
    </Dialog>
  );
}
