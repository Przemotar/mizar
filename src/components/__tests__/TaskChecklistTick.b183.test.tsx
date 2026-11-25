// @vitest-environment jsdom
//
// B183 (15): a checklist task ticked done while the list shows - the check pops, the strike draws
// in, the count cross-fades. A resumed list (already done at its first paint) and Motion Off play
// nothing; the done row still reads as struck.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TaskChecklist } from "@/components/claude/TaskChecklist";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";

// B525 (S1): the list folds into the row by default; these tests read the open drawer
useSubagentPanelStore.getState().setTasksOpen("k", true);
import { LIVE_MS } from "@/lib/use-live-change";
import type { RenderedMessage } from "@/lib/claude-session";

let n = 0;
const msg = (name: string, input: Record<string, unknown>, result: string): RenderedMessage => ({
  id: `m-${++n}`,
  role: "assistant",
  timestamp: 1000,
  finalized: true,
  contentBlocks: [{ type: "tool_use" as const, toolUseId: `tu-${n}`, toolName: name, input, result: { content: result, isError: false } }],
});
const created = [
  msg("TaskCreate", { subject: "Write the parser", activeForm: "Writing the parser" }, "Task #1 created successfully"),
  msg("TaskCreate", { subject: "Run the suite" }, "Task #2 created successfully"),
  msg("TaskUpdate", { taskId: 1, status: "in_progress" }, "Updated task #1 status"),
];
const done1 = [...created, msg("TaskUpdate", { taskId: 1, status: "completed" }, "Updated task #1 status")];

const row = (c: HTMLElement, i: number) => c.querySelectorAll("li")[i] as HTMLElement;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});

describe("B183 (15) the checklist tick", () => {
  it("a live in_progress -> completed ticks that row only, and the count cross-fades", () => {
    const { container, rerender } = render(<TaskChecklist messages={created} drawerKey="k" />);
    expect(container.querySelector(".lc-b183-check, .is-ticking, .lc-b183-fade")).toBeNull();
    rerender(<TaskChecklist messages={done1} drawerKey="k" />);
    expect(row(container, 0).querySelector(".lc-b183-check")).not.toBeNull();
    expect(row(container, 0).querySelector(".lc-task-text.is-done.is-ticking")).not.toBeNull();
    expect(row(container, 1).querySelector(".lc-b183-check, .is-ticking")).toBeNull();
    expect(container.querySelector("[data-testid='task-checklist-count'] .lc-b183-fade")?.textContent).toBe("1");
  });

  it("a resumed checklist (already done at its first paint) plays nothing, but reads as struck", () => {
    const { container } = render(<TaskChecklist messages={done1} drawerKey="k" />);
    expect(container.querySelector(".lc-b183-check, .is-ticking, .lc-b183-fade")).toBeNull();
    expect(row(container, 0).querySelector(".lc-task-text.is-done")).not.toBeNull();
  });

  it("the check's wrapper keeps its display and alignment when the live pop's class comes off", () => {
    // the two rules the wrapper wears, as styles.css declares them
    const css = readFileSync(join(process.cwd(), "src", "styles.css"), "utf8");
    const rules = [/^\.lc-task-check \{[^}]*\}/m, /^\.lc-b183-check \{[^}]*\}/m].map((re) => css.match(re)?.[0] ?? "");
    expect(rules.every(Boolean)).toBe(true);
    const style = document.createElement("style");
    style.textContent = rules.join("\n");
    document.head.appendChild(style);
    try {
      vi.useFakeTimers();
      const { container, rerender } = render(<TaskChecklist messages={created} drawerKey="k" />);
      rerender(<TaskChecklist messages={done1} drawerKey="k" />);
      const live = row(container, 0).querySelector<HTMLElement>("[data-testid='task-check']")!;
      expect(live.classList.contains("lc-b183-check")).toBe(true);
      const during = { display: getComputedStyle(live).display, align: getComputedStyle(live).verticalAlign };
      act(() => void vi.advanceTimersByTime(LIVE_MS + 10));
      const rest = row(container, 0).querySelector<HTMLElement>("[data-testid='task-check']")!;
      expect(rest.classList.contains("lc-b183-check")).toBe(false);
      expect({ display: getComputedStyle(rest).display, align: getComputedStyle(rest).verticalAlign }).toEqual(during);
      expect(during).toEqual({ display: "inline-flex", align: "-2px" });
      // the history row (never live) sits the same way
      const history = render(<TaskChecklist messages={done1} drawerKey="k" />).container.querySelector<HTMLElement>("[data-testid='task-check']")!;
      expect(getComputedStyle(history).display).toBe("inline-flex");
    } finally {
      style.remove();
      vi.useRealTimers();
    }
  });

  it("Motion Off: the tick lands at once", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { container, rerender } = render(<TaskChecklist messages={created} drawerKey="k" />);
    rerender(<TaskChecklist messages={done1} drawerKey="k" />);
    expect(container.querySelector(".lc-b183-check, .is-ticking, .lc-b183-fade")).toBeNull();
    expect(row(container, 0).querySelector(".lc-task-text.is-done")).not.toBeNull();
  });
});
