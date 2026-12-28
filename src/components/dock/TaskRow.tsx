import { useState } from "react";
import { Check, CircleDashed, ListTodo, Square } from "lucide-react";
import type { DerivedTask } from "@/lib/task-list";
import { useLiveChange } from "@/lib/use-live-change";
import { useLiveTicks } from "@/lib/use-live-ticks";

const wordsOf = (t: DerivedTask) => (t.status === "in_progress" && t.activeForm ? t.activeForm : t.subject);

/** Claude Code's task list as one row: the present task, how far; a click opens the whole list. */
export function TaskRow({ tasks, done }: { tasks: DerivedTask[]; done: number }) {
  const [open, setOpen] = useState(false);
  // a task ticked while the list shows pops its check; one that was done before does not
  const { ticked } = useLiveTicks(tasks);
  const rolled = useLiveChange(done, (a, b) => b > a);
  const now = tasks.find((t) => t.status === "in_progress") ?? tasks.find((t) => t.status !== "completed");
  return (
    <li className="tasks" data-testid="dock-tasks">
      <button type="button" className="row" aria-expanded={open} title={open ? "Show only the present task" : "Show the whole task list"} onClick={() => setOpen(!open)}>
        <ListTodo size={14} aria-hidden />
        <span className="name">{now ? wordsOf(now) : "All tasks done"}</span>
        <span className="bar" aria-hidden><i style={{ transform: `scaleX(${done / tasks.length})` }} /></span>
        <span className="time" data-testid="dock-tasks-count"><span key={rolled.stamp} className={rolled.live ? "lc-b183-fade" : undefined}>{done}</span> of {tasks.length} tasks</span>
      </button>
      {open && (
        <ul data-testid="dock-task-list">
          {tasks.map((t, i) => {
            const live = t.id !== null && ticked.has(t.id);
            return (
              <li key={t.id ?? `new-${i}`} data-status={t.status} data-ticked={live || undefined} title={t.subject}>
                {t.status === "completed" ? <span className={live ? "lc-b183-check" : undefined} data-testid="task-check"><Check size={13} aria-hidden /></span> : t.status === "in_progress" ? <CircleDashed size={13} aria-hidden /> : <Square size={13} aria-hidden />}
                <span>{wordsOf(t)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
