// mizar-running-list (his pick 2026-11-27, variant C): a session no pane of this window shows, as an
// Inbox row - the agent's badge, the project and the session's name, its state, the first line of
// its last message, and a hollow dot (not attached: in background / other window). A click attaches
// it (background: a pane re-attaches to it; another program's: a watching pane, B462). The old
// lists' actions stay on the row: Pin and End for a background one, Take over for another program's.

import { compactAge } from "@/lib/relative-time";
import { useState } from "react";
import clsx from "clsx";
import { Check, Pin } from "lucide-react";
import { agentInitials, inkOn } from "@/lib/agent-initials";
import { isRun, workOwner } from "@/lib/work-owner";
import { agentForCwd, agentForSessionCwd, BACKGROUND_CHANGED_EVENT, folderName, readIdlePins, stateWord, writeIdlePins } from "@/lib/background-sessions";
import { offersClose, type DetachedRow } from "@/lib/detached-rows";
import { noteSeen } from "@/stores/paneSignalStore";
import { openSessionInPane } from "@/lib/open-session";
import { endBackgroundSession } from "@/lib/tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { TakeOverActions } from "@/components/session/TakeOverActions";
import { useTakeover } from "@/lib/take-over";

export function DetachedRowButton({
  row,
  color,
  lastLine,
  now,
  lit,
  settled = false,
  onSettle,
}: {
  row: DetachedRow;
  color: (agentId: string) => string;
  lastLine: string | null | undefined;
  now: number;
  /** In Came back to you: the row takes the waiting light. */
  lit: boolean;
  /** D0033: Settle, as on a pane's row (E on the row, the check on hover). */
  settled?: boolean;
  onSettle?: (name: string) => void;
}) {
  const agents = useAgentsStore((s) => s.agents);
  const openWatch = useTabsStore((s) => s.openWatch);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pins, setPins] = useState(readIdlePins);
  const armed = useTakeover((s) => s.armed?.session_uuid === row.uuid);
  // B459: a take over that failed says so on its row (the old Elsewhere list did)
  const takeOverFailed = useTakeover((s) => (s.failed?.uuid === row.uuid ? s.failed : null));
  const agent = row.kind === "background" ? agentForCwd(agents, row.cwd) : agentForSessionCwd(agents, row.cwd);
  // B651: named by the agent that owns the work: a test copy is "test · <runner>", not the project its folder ends with
  const owner = row.kind === "outside" ? workOwner(agents, { cwd: row.cwd, spawnedByCwd: row.machine?.spawned_by_cwd, run: !!row.machine && isRun(row.machine) }) : null;
  const project = (owner?.kind === "test" ? owner.name : null) ?? agent?.label ?? owner?.name ?? folderName(row.cwd);
  const tinted = !!agent && owner?.kind !== "test";
  const badgeColor = tinted ? color(agent.id) : "var(--fg-muted)";
  const state = stateWord(row.state);
  const idleMs = row.lastActivityMs === null ? null : now - row.lastActivityMs;
  const time = compactAge(row.state === "working" || idleMs === null ? now - row.startedAt : idleMs);
  const where = row.kind === "background" ? "in background" : "other window";
  const pinned = pins.has(row.uuid);
  // a pinned session is never ended for being idle (B378), so it never offers Close?
  const close = offersClose(row, now) && !pinned;

  const attach = async () => {
    noteSeen(row.uuid);
    if (row.kind === "outside" && row.machine) {
      openWatch(row.machine, agent?.id ?? "", project);
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await openSessionInPane(row.uuid, row.cwd);
    } finally {
      setBusy(false);
      window.dispatchEvent(new Event(BACKGROUND_CHANGED_EVENT));
    }
  };
  const end = async () => {
    setBusy(true);
    setFailed(false);
    try {
      if (!(await endBackgroundSession(row.uuid))) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      window.dispatchEvent(new Event(BACKGROUND_CHANGED_EVENT));
    }
  };
  const togglePin = () => {
    const next = new Set(pins);
    if (next.has(row.uuid)) next.delete(row.uuid);
    else next.add(row.uuid);
    writeIdlePins(next);
    setPins(next);
  };

  return (
    <div className={clsx("lc-inbox-row is-detached", close && "has-close", settled && "is-settled")} data-testid={row.kind === "background" ? "background-session-row" : "outside-session-row"} data-detached="1" data-kind={row.kind} data-session-id={row.uuid} data-state={row.state ?? undefined} data-armed={armed ? "1" : undefined}>
      <button
        type="button"
        data-testid={row.kind === "background" ? "background-session-open" : "outside-session-open"}
        // B889: the second line (where it runs) is always drawn, so the row always has its height
        className={clsx("lc-sb-session", "is-detached", lit && "att-waits", row.state === "working" && "is-working", "has-act")}
        disabled={busy}
        onClick={() => void attach()}
        onKeyDown={(e) => {
          if (onSettle && e.key.toLowerCase() === "e" && !e.ctrlKey && !e.metaKey && !e.altKey) onSettle(row.title ? `${project} · ${row.title}` : project);
        }}
        title={`${project}${row.title ? ` · ${row.title}` : ""}\n${state ? `Now: ${state}\n` : ""}Not attached: ${row.kind === "background" ? "it runs in Claude Code's background or a session host" : "another program holds it"}. Click to ${row.kind === "background" ? (agent || !row.cwd ? "attach it in a pane" : `add ${folderName(row.cwd)} to your projects and attach it there`) : "watch it in a pane"}.\nSession ${row.uuid}\nFolder: ${row.cwd ?? "unknown"}`}
      >
        <span className="lc-sb-session-l1">
          <span className="lc-agent-badge is-small" aria-hidden style={{ background: badgeColor, color: tinted ? inkOn(badgeColor) : "var(--bg-surface)" }}>
            {agentInitials(project)}
          </span>
          <span className="lc-sb-session-agent">{project}</span>
          <span className="lc-sb-session-title">{row.title && row.title !== project ? row.title : ""}</span>
          <span className="lc-sb-session-state" data-testid="background-session-state" data-state={row.state ?? undefined}>
            {armed ? "after this turn" : close ? "" : `${state ? `${state} · ` : ""}${time}`}
          </span>
        </span>
        <span className="lc-sb-session-act lc-detached-l2">
          <span className="lc-sb-dot is-off" aria-hidden />
          <span className="where">{where}</span>
          {lastLine && <span className="sep" aria-hidden>{" · "}</span>}
          {lastLine && <span className="last" data-testid="detached-row-last">{lastLine}</span>}
          {failed && <span className="err"> · still running, End failed</span>}
          {takeOverFailed && <span className="err" title={takeOverFailed.why}> · could not take over</span>}
        </span>
      </button>
      {close && (
        <button type="button" className="lc-close-offer" data-testid="detached-row-close" disabled={busy} onClick={() => void end()} title={`No input or output for ${compactAge(idleMs!)}: end this session (its Claude Code process stops)`}>
          Close? {compactAge(idleMs!)}
        </button>
      )}
      <span className="lc-inbox-hacts">
        {onSettle && (
          <button type="button" className="lc-icon-btn is-xs" data-testid="inbox-settle" title={settled ? "Unsettle (E)" : "Settle (E)"} aria-label="Settle" onClick={() => onSettle(row.title ? `${project} · ${row.title}` : project)}>
            <Check size={13} aria-hidden />
          </button>
        )}
        {row.kind === "background" ? (
          <>
            <button type="button" className="lc-icon-btn is-xs" data-testid="background-session-pin" aria-pressed={pinned} aria-label={pinned ? "Unpin: may end when idle" : "Pin: never end for being idle"} title={pinned ? "Pinned: never ended for being idle" : "Pin: never end this session for being idle"} onClick={togglePin}>
              <Pin size={12} aria-hidden fill={pinned ? "currentColor" : "none"} />
            </button>
            {!close && (
              <button type="button" className="lc-bg-act" data-testid="background-session-end" disabled={busy} onClick={() => void end()} title="End this session: its Claude Code process stops">
                End
              </button>
            )}
          </>
        ) : (
          row.machine && <TakeOverActions session={row.machine} hasProject={!!agent} />
        )}
      </span>
    </div>
  );
}
