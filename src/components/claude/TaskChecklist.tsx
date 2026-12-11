// s811 (user-caught): the native Claude Code task list ("Todo" checkboxes the TUI draws under
// its spinner) rendered nowhere in the rich view. This is that list — derived from
// TaskCreate/TaskUpdate tool calls (lib/task-list.ts), shown at the conversation's tail.
// Idiom mirrors the TUI: ✓ done (struck), ◐ in progress (amber, activeForm), □ pending.
//
// B525 (owner 2026-11-18, the maintainer's pick S1 on the mockup page): the task list is one of the row above the
// input - beside the background commands chip and the subagents line, in the conversation's width -
// with the subagents header's grammar (caret, Show / Hide, the title, the count as a chip). Folded
// (the default) it is one line: the count, a progress bar and the task in progress; open, it is the
// drawer under the row, and only one drawer is open at a time (subagentPanelStore).

import { useMemo } from "react";
import { Check, CircleDashed, Square } from "lucide-react";
import { FoldCaret } from "@/components/ui/icons";
import { Chip } from "@/components/ui/Chip";
import type { RenderedMessage } from "@/lib/claude-session";
import { deriveTaskList, hasTaskCall } from "@/lib/task-list";
import { useLiveChange } from "@/lib/use-live-change";
import { useLiveTicks } from "@/lib/use-live-ticks";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { traceTrayToggle } from "@/lib/tray-jitter-trace";

/** B843: `older` = the messages loaded but not drawn (a long conversation's start): a task made there
 *  is still on the list - its later updates were dropped with it, and "3/8" fell or went away. */
export function TaskChecklist({ messages, older, drawerKey }: { messages: RenderedMessage[]; older?: readonly RenderedMessage[]; drawerKey: string }) {
  const before = useMemo(() => (older ?? []).filter(hasTaskCall), [older]);
  const tasks = useMemo(() => deriveTaskList([...before, ...messages]), [before, messages]);
  const open = useSubagentPanelStore((st) => st.tasksOpenBySession[drawerKey] === true);
  const toggle = () => useSubagentPanelStore.getState().setTasksOpen(drawerKey, !open);
  const done = tasks.filter((t) => t.status === "completed").length;
  // B183 (15): a task ticked done while the list shows: its check pops, the strike draws in from the
  // left, the count cross-fades. A resumed list (everything done at its first paint) plays nothing.
  const { ticked } = useLiveTicks(tasks);
  const count = useLiveChange(done, (a, b) => b > a);
  if (tasks.length === 0) return null;
  const current = tasks.find((t) => t.status === "in_progress");
  const header = (
    <button
      type="button"
      className="lc-subagents-head"
      data-testid="task-checklist-toggle"
      aria-expanded={open}
      onClick={(e) => {
        traceTrayToggle(e.currentTarget, open ? "tasks hide" : "tasks show"); // B543
        toggle();
      }}
      title={open ? "Hide the task list (it folds to this one line)" : "Claude Code's task list, from its TaskCreate / TaskUpdate calls. Click to show it."}
    >
      <span className="lc-subagents-head-toggle" aria-hidden>
        <FoldCaret open={open} /> {open ? "Hide" : "Show"}
      </span>
      <span className="lc-subagents-head-title">Tasks</span>
      <Chip variant="status" className="lc-chip--count" data-testid="task-checklist-count">
        {/* one text run: the chip's flex gap would part "2" from "/3" */}
        <span>
          <span key={count.stamp} className={count.live ? "lc-b183-fade" : undefined}>
            {done}
          </span>
          /{tasks.length}
        </span>
      </Chip>
      <span className="lc-tasks-progress" aria-hidden>
        <i style={{ width: `${Math.round((done / tasks.length) * 100)}%` }} />
      </span>
      {!open && current && (
        <span className="lc-tasks-current" data-testid="task-checklist-current">
          <CircleDashed size={11} aria-hidden /> {current.activeForm || current.subject}
        </span>
      )}
    </button>
  );
  if (!open) {
    return (
      <div className="lc-subagents-collapsed lc-tasks-chip" data-testid="task-checklist-chip">
        {header}
      </div>
    );
  }

  return (
    <div className="lc-subagents-panel lc-tasks-panel" data-testid="task-checklist">
      {header}
      {(
        <ul style={{ listStyle: "none", margin: 0, padding: "0 10px 8px", maxHeight: 180, overflowY: "auto" }}>
          {tasks.map((t, i) => {
            const live = t.id !== null && ticked.has(t.id);
            return (
            <li
              key={t.id ?? `pending-${i}`}
              data-ticked={live || undefined}
              style={{
                display: "flex",
                gap: 8,
                padding: "1px 0",
                color:
                  t.status === "completed"
                    ? "var(--fg-muted)"
                    : t.status === "in_progress"
                      ? "var(--chip-on)"
                      : "var(--fg-secondary)",
              }}
            >
              <span style={{ flex: "0 0 auto" }}>
                {t.status === "completed" ? (
                  // the wrapper is inline-flex and set 2 px down at rest too (styles.css `.lc-task-check`),
                  // so the check does not move when the live pop's class comes off
                  <span className={live ? "lc-task-check lc-b183-check" : "lc-task-check"} data-testid="task-check">
                    <Check size={12} aria-hidden />
                  </span>
                ) : t.status === "in_progress" ? <CircleDashed size={12} aria-hidden style={{ verticalAlign: "-2px" }} /> : <Square size={12} aria-hidden style={{ verticalAlign: "-2px" }} />}
              </span>
              {/* B183 (15): a done task's strike is a drawn 1 px line (styles.css `.lc-task-text`), so a
                  live tick can draw it in from the left; at rest it reads as the line-through it was. */}
              <span
                className={t.status === "completed" ? (live ? "lc-task-text is-done is-ticking" : "lc-task-text is-done") : "lc-task-text"}
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={t.subject}
              >
                {t.status === "in_progress" && t.activeForm ? t.activeForm : t.subject}
              </span>
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
