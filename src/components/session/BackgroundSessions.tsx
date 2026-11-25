// T1872 (owner s851 09:15) — "Running in background": the sessions a session host keeps alive
// that no pane shows. After a restart (an Update, a crash) the launcher used to have no pane, no
// list and no way to end them; three ran on for hours at ~300 MB each. Each row says which project,
// how long, how much memory, and offers Open (re-attach into a pane) and End (claude + its host).

import { useCallback, useEffect, useMemo, useState } from "react";
import { Pin } from "lucide-react";
import { endBackgroundSession, listBackgroundSessions, type HostedSession } from "@/lib/tauri";
import {
  BACKGROUND_CHANGED_EVENT,
  agentForCwd,
  folderName,
  formatAge,
  formatIdle,
  formatMemory,
  readIdleExitHours,
  readIdlePins,
  unadoptedSessions,
  writeIdlePins,
} from "@/lib/background-sessions";
import { useTabsStore } from "@/stores/tabsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { PRODUCT } from "@/lib/product";
import { pollWhileVisible } from "@/lib/visible-poll";
import { OutsideSessions } from "./OutsideSessions";

/** How often the list is re-read while the launcher runs (a host can end on its own). */
export const BACKGROUND_POLL_MS = 15_000;

export function BackgroundSessions() {
  const [hosted, setHosted] = useState<HostedSession[]>([]);
  // B459: until the first answer, a hosted session would read as somebody else's.
  const [hostedRead, setHostedRead] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const tabs = useTabsStore((s) => s.tabs);
  const openTab = useTabsStore((s) => s.openTab);
  const agents = useAgentsStore((s) => s.agents);
  // Only the ids matter; a new array per render would re-run the effect below.
  const paneIdsKey = tabs
    .map((t) => t.session?.session_id ?? t.overrides?.resume_uuid ?? "")
    .filter(Boolean)
    .sort()
    .join(",");

  const refresh = useCallback(() => {
    void listBackgroundSessions()
      .then((list) => {
        setHosted(Array.isArray(list) ? list : []);
        setNow(Date.now());
      })
      // Outside Tauri, or the command failed: nothing is claimed.
      .catch(() => setHosted([]))
      .finally(() => setHostedRead(true));
  }, []);

  useEffect(() => {
    // B273: rests while the window is hidden.
    return pollWhileVisible(refresh, BACKGROUND_POLL_MS);
  }, [refresh, paneIdsKey]);

  // B552: a pane's close finished ending (or keeping) its session: read the list at once.
  useEffect(() => {
    window.addEventListener(BACKGROUND_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(BACKGROUND_CHANGED_EVENT, refresh);
  }, [refresh]);

  const paneIds = useMemo(() => new Set(paneIdsKey ? paneIdsKey.split(",") : []), [paneIdsKey]);
  const rows = useMemo(() => unadoptedSessions(hosted, paneIds), [hosted, paneIds]);

  // B378: the pin and the hours the tooltip names; the idle /exit itself runs app-wide
  // (lib/idle-background.ts, review 2026-10-27: here it stopped with the sidebar collapsed).
  const [idleHours, setIdleHours] = useState(readIdleExitHours);
  const [pins, setPins] = useState(readIdlePins);
  useEffect(() => {
    const onPref = (e: Event) => {
      if ((e as CustomEvent<{ key?: string }>).detail?.key === "bgIdleExit") setIdleHours(readIdleExitHours());
    };
    window.addEventListener("lc-pref-changed", onPref);
    return () => window.removeEventListener("lc-pref-changed", onPref);
  }, []);
  const togglePin = (uuid: string) => {
    const next = new Set(pins);
    if (next.has(uuid)) next.delete(uuid);
    else next.add(uuid);
    writeIdlePins(next);
    setPins(next);
  };

  const outside = hostedRead ? <OutsideSessions hosted={hosted} paneSessionIds={paneIds} /> : null;
  if (rows.length === 0) return outside;

  const end = async (uuid: string) => {
    setBusy(uuid);
    setFailed(null);
    try {
      const gone = await endBackgroundSession(uuid);
      if (!gone) setFailed(uuid);
    } catch {
      setFailed(uuid);
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const open = async (h: HostedSession) => {
    const agent = agentForCwd(agents, h.cwd);
    if (!agent) return;
    setBusy(h.session_uuid);
    try {
      // A resume of a session its host still serves RE-ATTACHES (spawn_session_pty) - the pane
      // shows the running session, nothing new is started.
      await openTab(agent.id, agent.label, {
        resume_uuid: h.session_uuid,
        ...(h.cwd ? { working_dir_override: h.cwd } : {}),
      });
    } finally {
      setBusy(null);
      refresh();
    }
  };

  return (
    <>
    <div data-testid="background-sessions" className="lc-bg-sessions">
      <div className="lc-sidebar-section">
        <span className="label-eyebrow">Running in background · {rows.length}</span>
      </div>
      {rows.map((h) => {
        const agent = agentForCwd(agents, h.cwd);
        const name = agent?.label ?? folderName(h.cwd);
        const isBusy = busy === h.session_uuid;
        const pinned = pins.has(h.session_uuid);
        const idle = formatIdle(h.last_activity_ms, now);
        return (
          <div
            key={h.session_uuid}
            className="lc-bg-row"
            data-testid="background-session-row"
            data-session-id={h.session_uuid}
            title={`${h.title ? `${h.title}\n` : ""}Session ${h.session_uuid}\nRunning ${formatAge(h.started_at, now)}${idle ? `, ${idle}` : ""}\nFolder: ${h.cwd ?? "unknown"}\nclaude pid ${h.claude_pid ?? "unknown"}${
              h.in_cc_background
                ? "\nIt keeps running in Claude Code's background: your phone and claude agents can open it too."
                : `, host pid ${h.host_pid}\nIt keeps running in its session host after ${PRODUCT} closed or updated.`
            }`}
          >
            {/* B540 (owner 2026-11-18: he looked for a session by its name and found only folders):
                the session's own name leads, the project after it, muted */}
            <span className="title" data-testid="background-session-title">{h.title ?? name}</span>
            <span className="meta">
              {h.title && <span data-testid="background-session-project">{name} · </span>}
              {/* B378: how long it has been idle leads (it decides the /exit); the running time is in the tooltip */}
              {idle ? <span data-testid="background-session-idle">{idle}</span> : formatAge(h.started_at, now)} ·{" "}
              {/* B523: a session in Claude Code's background has no host of ours to measure */}
              {h.in_cc_background ? "in Claude Code's background" : formatMemory(h.memory_bytes)}
              {failed === h.session_uuid && <span className="err"> · still running, End failed</span>}
            </span>
            <span className="acts">
              <button
                type="button"
                className="lc-bg-act is-pin"
                data-testid="background-session-pin"
                aria-pressed={pinned}
                aria-label={pinned ? "Unpin: may end when idle" : "Pin: never end for being idle"}
                onClick={() => togglePin(h.session_uuid)}
                title={
                  pinned
                    ? "Pinned: this session is never ended for being idle. Click to unpin."
                    : idleHours > 0
                      ? `After ${idleHours} h with no input and no output, ${PRODUCT} types /exit into this session. Pin it to keep it running.`
                      : "Pin this session so it is never ended for being idle (the idle end is off in Settings)."
                }
              >
                <Pin size={12} aria-hidden fill={pinned ? "currentColor" : "none"} />
              </button>
              <button
                type="button"
                className="lc-bg-act"
                data-testid="background-session-open"
                disabled={!agent || isBusy}
                onClick={() => void open(h)}
                title={
                  agent
                    ? `Open this session in a pane (${agent.label})`
                    : "No project in the sidebar has this folder, so it cannot open in a pane. End it, or add the folder as a project."
                }
              >
                Open
              </button>
              <button
                type="button"
                className="lc-bg-act"
                data-testid="background-session-end"
                disabled={isBusy}
                onClick={() => void end(h.session_uuid)}
                title="End this session: its Claude Code process and its session host stop"
              >
                End
              </button>
            </span>
          </div>
        );
      })}
    </div>
    {outside}
    </>
  );
}
