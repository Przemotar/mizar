// What runs beside a conversation, in one panel over the message box: the task list, the helpers, the commands in the
// background, the messages that wait. Its head sums it up and folds it; with nothing running it is that one line, and with
// nothing at all it is not there. While a question waits for the user only the messages stay.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, X } from "lucide-react";
import type { RenderedMessage } from "@/lib/claude-session";
import { OPEN_BACKGROUND_EVENT } from "@/lib/background-redirect";
import { useSharedNow } from "@/lib/shared-clock";
import { deriveTaskList, hasTaskCall } from "@/lib/task-list";
import { openSubagentWindow } from "@/lib/subagent-window";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { useSubagentViewStore } from "@/stores/subagentViewStore";
import { SubagentViewerOverlay } from "../claude/SubagentViewer";
import { CommandRow } from "./CommandRow";
import { HelperRow } from "./HelperRow";
import { TaskRow } from "./TaskRow";
import { useBackgroundCommands, useHomeDir } from "./use-commands";
import { useHelpers, type Helper, type HelperSource } from "./use-helpers";

/** On the pane while a command runs: the last line of a turn then opens it ("1 shell still running"). */
export const BG_RUNNING_ATTR = "data-bg-running";

interface Props extends HelperSource {
  tabId?: string;
  /** Messages loaded but not drawn (the start of a long conversation): their tasks are still on the list. */
  older?: readonly RenderedMessage[];
  processStartedAt?: string | null;
  cwd?: string | null;
  /** The messages that wait, and how many. */
  waiting?: ReactNode;
  waits?: number;
  /** A question or a permission waits for the user. */
  asking?: boolean;
  onHelpersRunning?: (n: number) => void;
  onCommandsRunning?: (n: number) => void;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The helpers that no longer work: one that only went silent is not called done. */
function endedWords(ended: Helper[]): string {
  const silent = ended.filter((h) => h.dot === "stale").length;
  const over = ended.length - silent;
  if (silent === 0) return count(over, "helper done", "helpers done");
  return over === 0 ? `${count(silent, "helper", "helpers")} silent for a while` : `${count(over, "helper done", "helpers done")}, ${silent} silent`;
}

export function Dock(p: Props) {
  const { messages, sessionId, tabId, older, asking = false, waits = 0, onHelpersRunning, onCommandsRunning } = p;
  const [reading, setReading] = useState(false);
  const { working, done, running, stateOf } = useHelpers(p, reading);
  const commands = useBackgroundCommands(messages, p.processStartedAt);
  const earlier = useMemo(() => (older ?? []).filter(hasTaskCall), [older]);
  const tasks = useMemo(() => deriveTaskList([...earlier, ...messages]), [earlier, messages]);
  const tasksDone = tasks.filter((t) => t.status === "completed").length;
  useEffect(() => onHelpersRunning?.(running), [running, onHelpersRunning]);
  useEffect(() => onCommandsRunning?.(commands.length), [commands.length, onCommandsRunning]);

  const root = useRef<HTMLDivElement>(null);
  const viewing = useSubagentViewStore((s) => (sessionId ? (s.viewing[sessionId] ?? null) : null));
  const byHand = useSubagentPanelStore((s) => (sessionId ? s.collapsedBySession[sessionId] : undefined));
  const closed = useSubagentPanelStore((s) => (sessionId ? s.hiddenBySession[sessionId] : undefined));
  const foldedAtFirst = useMessageStyleStore((s) => s.subagentsCollapsed);
  const [showDone, setShowDone] = useState(false);
  const [showTasks, setShowTasks] = useState(false);
  // opened from a turn's last line: for now, not as the user's choice for this session
  const [linked, setLinked] = useState(false);
  const [openCommand, setOpenCommand] = useState<string | null>(null);
  const live = running + commands.length;
  const busy = live + waits > 0 || working.length > 0;
  const folded = !asking && !(linked && commands.length > 0) && (byHand ?? (foldedAtFirst || !busy));
  useEffect(() => setReading(!folded && !asking), [folded, asking]); // a helper's own file is read for its row only
  const now = useSharedNow(commands.length > 0);
  const home = useHomeDir(openCommand !== null);
  const fold = (next: boolean) => {
    setLinked(false);
    if (sessionId) useSubagentPanelStore.getState().setCollapsed(sessionId, next);
  };

  const firstCommand = commands[0]?.taskId ?? null;
  useEffect(() => {
    const pane = root.current?.closest(".lc-pane");
    if (!firstCommand || !pane) return;
    pane.setAttribute(BG_RUNNING_ATTR, "1");
    const open = () => {
      setLinked(true);
      setOpenCommand(firstCommand);
    };
    pane.addEventListener(OPEN_BACKGROUND_EVENT, open);
    return () => {
      pane.removeAttribute(BG_RUNNING_ATTR);
      pane.removeEventListener(OPEN_BACKGROUND_EVENT, open);
    };
  }, [firstCommand]);

  // closed with its X while nothing ran: it stays away until something new comes
  const ids = [...working, ...done].map((h) => h.id).concat(tasks.map((t, i) => `task:${t.id ?? i}`));
  const away = !busy && !!closed && ids.every((id) => closed.includes(id));
  const empty = asking ? waits === 0 : !busy && (ids.length === 0 || away);

  const parts = [
    running > 0 && count(running, "helper works", "helpers work"),
    commands.length > 0 && count(commands.length, "command in the background", "commands in the background"),
    waits > 0 && count(waits, "message waits", "messages wait"),
    !live && done.length + working.length > 0 && endedWords([...done, ...working]),
    tasks.length > 0 && (folded || !busy) && `${tasksDone} of ${count(tasks.length, "task", "tasks")}`,
  ].filter((x): x is string => !!x && !(asking && !/wait/.test(x)));

  return (
    <>
      {viewing && sessionId && (
        <SubagentViewerOverlay
          target={{ ...viewing, state: stateOf(viewing.agentId) }}
          onClose={() => useSubagentViewStore.getState().leave(sessionId)}
          changesPane={tabId ? { tabId, cwd: p.workingDir } : undefined}
          onOpenWindow={() => void openSubagentWindow(sessionId, viewing.agentId, viewing.title, stateOf(viewing.agentId)).catch(() => {})}
        />
      )}
      <div ref={root} className="lc-runs" data-testid="dock" data-folded={folded ? "1" : undefined} data-live={live > 0 && !asking ? "1" : undefined} hidden={empty}>
        <div className="head">
          <button type="button" className="toggle" data-testid="dock-toggle" aria-expanded={!folded} disabled={asking} onClick={() => fold(!folded)} title={`${parts.join(" · ")}\n${folded ? "Show what runs beside the conversation" : "Fold it to this line"}`}>
            <ChevronRight size={13} aria-hidden className="chev" />
            <span className="dot" aria-hidden />
            <span className="sum" data-testid="dock-sum">{parts.map((t, i) => <span key={i}>{i > 0 && " · "}{i === 0 ? <b>{t}</b> : t}</span>)}</span>
            {!asking && <span className="act">{folded ? "Show" : "Hide"}</span>}
          </button>
          {!busy && !asking && sessionId && (
            <button type="button" className="ui-ib" data-testid="dock-close" aria-label="Close" title="Close it until something new runs" onClick={() => useSubagentPanelStore.getState().hide(sessionId, ids)}>
              <X size={13} aria-hidden />
            </button>
          )}
        </div>
        {/* folded, the rows of the waiting messages stay mounted: the message box draws its parked ones into them */}
        <div className="body" hidden={folded}>
          {!asking && !folded && (
            <ul className="rows" data-testid="dock-rows">
              {tasks.length > 0 && <TaskRow tasks={tasks} done={tasksDone} open={showTasks} onToggle={() => setShowTasks(!showTasks)} />}
              {working.map((h) => <HelperRow key={h.id} helper={h} sessionId={sessionId!} />)}
              {commands.map((c) => (
                <CommandRow key={c.taskId} cmd={c} now={now} open={openCommand === c.taskId} onToggle={() => setOpenCommand(openCommand === c.taskId ? null : c.taskId)} ctx={{ cwd: p.cwd ?? null, home, jobId: sessionId ? sessionId.slice(0, 8) : null }} />
              ))}
              {done.length > 0 && (
                <li>
                  <button type="button" className="row is-fold" data-testid="dock-done" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
                    <ChevronRight size={13} aria-hidden className="chev" /> {endedWords(done)}
                  </button>
                </li>
              )}
              {showDone && done.map((h) => <HelperRow key={h.id} helper={h} sessionId={sessionId!} />)}
            </ul>
          )}
          {p.waiting}
        </div>
      </div>
    </>
  );
}
