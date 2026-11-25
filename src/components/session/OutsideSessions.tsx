// B459 (owner 2026-11-05: "on the left there should be all Claude Code sessions of the machine, not
// only what Mizar starts", "begin on the phone, go on at the PC", "you should not care how it was
// spawned"): the sessions other programs run here, from Claude Code's own registry. A click opens one
// in a watching pane (B462); Take over continues it here (lib/take-over.ts).

import { useCallback, useEffect, useMemo, useState } from "react";
import { listMachineSessions, type HostedSession, type MachineSession } from "@/lib/tauri";
import { agentForSessionCwd, folderName, formatAge, outsideSessions } from "@/lib/background-sessions";
import { useTakeover } from "@/lib/take-over";
import { useTabsStore } from "@/stores/tabsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { pollWhileVisible } from "@/lib/visible-poll";
import { TakeOverActions } from "./TakeOverActions";

/** How often the registry is re-read: a process starts and ends on its own. */
export const OUTSIDE_POLL_MS = 15_000;

export const statusWord = (status: string) => (status === "idle" ? "idle" : status === "busy" ? "working" : status);

export function OutsideSessions({
  hosted,
  paneSessionIds,
}: {
  hosted: readonly HostedSession[];
  paneSessionIds: ReadonlySet<string>;
}) {
  const [machine, setMachine] = useState<MachineSession[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const armedId = useTakeover((s) => s.armed?.session_uuid ?? null);
  const failed = useTakeover((s) => s.failed);
  const agents = useAgentsStore((s) => s.agents);
  const openWatch = useTabsStore((s) => s.openWatch);
  // Only the ids: a new array per render would re-render every row.
  const watchedKey = useTabsStore((s) =>
    s.tabs.map((t) => (t.kind === "watch" ? (t.watching?.session_uuid ?? "") : "")).join(" "),
  );

  const refresh = useCallback(() => {
    void listMachineSessions()
      .then((list) => {
        setMachine(Array.isArray(list) ? list : []);
        setNow(Date.now());
      })
      .catch(() => {});
  }, []);

  useEffect(() => pollWhileVisible(refresh, OUTSIDE_POLL_MS), [refresh]);

  const rows = useMemo(() => outsideSessions(machine, paneSessionIds, hosted), [machine, paneSessionIds, hosted]);

  if (rows.length === 0) return null;

  return (
    <div data-testid="outside-sessions" className="lc-outside-sessions">
      <div className="lc-sidebar-section">
        <span className="label-eyebrow">Elsewhere on this machine · {rows.length}</span>
      </div>
      <div className="lc-outside-list">
        {rows.map((m) => {
          const agent = agentForSessionCwd(agents, m.cwd);
          const project = agent?.label ?? folderName(m.cwd);
          const title = m.title ?? m.name;
          const watched = watchedKey.split(" ").includes(m.session_uuid);
          return (
            <div
              key={m.session_uuid}
              role="button"
              tabIndex={0}
              className={`lc-bg-row is-outside${watched ? " is-watched" : ""}${armedId === m.session_uuid ? " is-armed" : ""}`}
              data-testid="outside-session-row"
              data-session-id={m.session_uuid}
              onClick={() => openWatch(m, agent?.id ?? "", project)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  openWatch(m, agent?.id ?? "", project);
                }
              }}
              title={`Watch this session\n${title}\nSession ${m.session_uuid}\nFolder: ${m.cwd}\nclaude pid ${m.pid}, started through ${m.entrypoint}\nAnother program runs this session.`}
            >
              <span className="title">{project} · {title}</span>
              <span className="meta">
                {armedId === m.session_uuid ? "after this turn" : `${statusWord(m.status)} · ${formatAge(m.started_at, now)}`}
                {failed?.uuid === m.session_uuid && <span className="err" title={failed.why}> · could not take over</span>}
              </span>
              <span className="acts">
                <TakeOverActions session={m} hasProject={!!agent} />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
