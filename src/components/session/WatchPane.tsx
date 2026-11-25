// B462 (the maintainer's pick 2026-11-05, variant 1 of docs/redesign/b462/mockups.html): a session another program
// runs, as a pane in the grid. Read-only: the transcript grows as the session writes it, nothing
// touches its process. Finished steps, not text mid-stream: the words in progress exist only in that
// process. Take over turns this pane into a working one in the same place (lib/take-over.ts).
// B503 (report 2026-11-09-1717, his request): drawn as a working pane draws its conversation - tool
// rows, groups, thinking, cards - live, with the input box shown and locked until Take over.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { paneCornerFlags, shellFlagRef } from "@/lib/shell-flags";
import { Lock, X } from "lucide-react";
import { listMachineSessions, readWatchTranscript, type MachineSession, type TranscriptMessage } from "@/lib/tauri";
import { agentForSessionCwd, formatAge } from "@/lib/background-sessions";
import { useTakeover } from "@/lib/take-over";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { pollWhileVisible } from "@/lib/visible-poll";
import { GRID_TAB_ATTR } from "@/lib/use-pane-drag";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { Messages } from "../claude/Messages";
import { BackgroundOutcomesContext, useBackgroundOutcomes } from "../conversation/background-outcomes";
import { statusWord } from "./OutsideSessions";
import { TakeOverActions } from "./TakeOverActions";

/** B503: the transcript's grown tail, read this often (the read parses only when the file grew). */
export const WATCH_POLL_MS = 1_500;
/** The machine's session list (its status), read less often. */
export const WATCH_STATUS_POLL_MS = 4_000;
/** What is drawn; a watching pane is for what happens now, the rest is in the session. */
export const WATCH_TAIL = 80;

export function WatchPane({
  tab,
  isActive,
  isSolo,
  slot,
  span,
  corner,
}: {
  tab: Tab;
  isActive: boolean;
  isSolo: boolean;
  slot?: number;
  span?: { rows?: number; cols?: number };
  corner?: string;
}) {
  const session = tab.watching!;
  const [live, setLive] = useState<MachineSession | null>(session);
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const seenLen = useRef(0);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const closeTab = useTabsStore((s) => s.closeTab);
  const setActive = useTabsStore((s) => s.setActive);
  const agents = useAgentsStore((s) => s.agents);
  const armed = useTakeover((s) => s.armed?.session_uuid === session.session_uuid);
  const failed = useTakeover((s) => (s.failed?.uuid === session.session_uuid ? s.failed.why : null));

  const refresh = useCallback(() => {
    void readWatchTranscript(session.cwd, session.session_uuid, seenLen.current, WATCH_TAIL)
      .then((read) => {
        seenLen.current = read.len;
        setFailure(null);
        if (read.messages) setMessages(read.messages);
      })
      .catch((e) => setFailure(String(e)));
  }, [session.cwd, session.session_uuid]);

  const refreshStatus = useCallback(() => {
    void listMachineSessions()
      .then((list) => {
        setLive((Array.isArray(list) ? list : []).find((m) => m.session_uuid === session.session_uuid) ?? null);
        setNow(Date.now());
      })
      .catch(() => {});
  }, [session.session_uuid]);

  useEffect(() => pollWhileVisible(refresh, WATCH_POLL_MS), [refresh]);
  useEffect(() => pollWhileVisible(refreshStatus, WATCH_STATUS_POLL_MS), [refreshStatus]);

  // B503: the same parse and the same list a working pane draws (it follows the end the same way)
  const rendered = useMemo(() => transcriptToRenderedMessages(messages), [messages]);
  // B581: a backgrounded subagent's row ends with its task notification here too.
  const backgroundOutcomes = useBackgroundOutcomes(rendered);
  const working = live?.status === "busy";
  const hasProject = !!agentForSessionCwd(agents, session.cwd);

  return (
    <div
      data-testid="watch-pane"
      ref={shellFlagRef(...paneCornerFlags(corner, isActive))}
      data-session-id={session.session_uuid}
      data-slot={slot}
      data-solo={isSolo ? "1" : undefined}
      data-corner={corner}
      data-span-rows={span?.rows}
      data-span-cols={span?.cols}
      className={`lc-pane lc-watch${isActive ? " lc-pane-active" : ""}${isSolo ? " lc-pane-solo" : ""}`}
      {...{ [GRID_TAB_ATTR]: tab.tabId }}
      onMouseDown={() => setActive(tab.tabId)}
      style={slot ? { order: slot } : undefined}
    >
      <div className="lc-watch-head">
        <span className="project">{tab.label}</span>
        <span className="title" title={session.title ?? session.name}>{session.title ?? session.name}</span>
        <span className="tag" data-testid="watch-tag">Watching</span>
        <button
          type="button"
          className="close"
          data-testid="watch-close"
          aria-label="Close this view"
          title="Close this view. The session goes on."
          onClick={() => void closeTab(tab.tabId)}
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      <div ref={setScrollEl} className="lc-subv-scroll lc-watch-feed" data-testid="watch-feed">
        {failure && <div className="lc-resume-msg">Nothing to show yet: {failure}</div>}
        <BackgroundOutcomesContext.Provider value={backgroundOutcomes}>
          <Messages
            messages={rendered}
            verbose={false}
            isTranscriptMode={false}
            scrollParent={scrollEl}
            turnInProgress={working}
            sessionId={session.session_uuid}
            cwd={session.cwd}
          />
        </BackgroundOutcomesContext.Provider>
      </div>
      {/* B503: the box he would write in, locked: nothing reaches a session another program runs */}
      <div className="lc-watch-input" data-testid="watch-input" aria-disabled="true" title="Take over this session to write to it.">
        <Lock size={13} aria-hidden />
        <span>Take over to write to this session</span>
      </div>
      <div className="lc-watch-foot" data-testid="watch-foot">
        <span className="state">
          {armed
            ? "after this turn"
            : live
              ? `${statusWord(live.status)} · ${formatAge(live.started_at, now)}`
              : "its process has ended"}
        </span>
        {!armed && <span className="note">Another program runs this session.</span>}
        {failed && <span className="err" title={failed}>could not take over</span>}
        <span className="fill" />
        <TakeOverActions session={live ?? { ...session, status: "idle" }} hasProject={hasProject} />
      </div>
    </div>
  );
}
