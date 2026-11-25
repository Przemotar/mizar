// @vitest-environment jsdom
//
// T1876 follow-up (owner s852 13:36, screenshot "conversation-thinking-box.png"; spec: T1876 § Status
// s851 + mock v8): the New conversation style's leftovers against the agreed mock.
//   1. thinking is a plain "› THINKING" line, not Classic's dashed box;
//   2. a side-by-side diff next to the unified one;
//   3. readable labels in the Context panel's Start tab (not "total_tokens_remi…", "environment");

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getContextLoadText: vi.fn().mockResolvedValue(null),
}));

import { Messages } from "@/components/claude/Messages";
import { NewDiffBox, splitRows } from "@/components/conversation/NewToolBody";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { loadTitle } from "@/lib/conversation-new";
import type { RenderedMessage } from "@/lib/claude-session";
import type { FileDiff } from "@/lib/new-diff";

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.clear();
  useMessageStyleStore.setState({ diffLayout: "unified" });
});

const THINKING: RenderedMessage[] = [
  { id: "u", role: "user", contentBlocks: [{ type: "text", text: "Hi" }], timestamp: 1, finalized: true },
  {
    id: "a",
    role: "assistant",
    contentBlocks: [{ type: "thinking", thinking: "I need to print the confirmation line first." }],
    timestamp: 2,
    finalized: true,
  },
];

describe("1. thinking in the New style is a plain line", () => {
  it("New: no dashed rule and no tint; the THINKING label and the preview stay", () => {
    render(<Messages messages={THINKING} />);
    const block = screen.getByTestId("thinking-block");
    expect(block.getAttribute("data-plain")).toBe("true");
    expect(block.style.borderLeft).toBe("");
    expect(block.style.background).toBe("");
    expect(block.textContent).toContain("THINKING");
    expect(block.textContent).toContain("I need to print the confirmation line first.");
  });

});

const DIFF: FileDiff = {
  path: "/repo/src/days.ts",
  added: 2,
  removed: 1,
  hunks: [
    [
      { t: "ctx", old: 41, new: 41, text: "const [open, setOpen] = useState(false);" },
      { t: "del", old: 42, new: null, text: "const days = props.days;" },
      { t: "add", old: null, new: 42, text: "const days = useMemo(() => normalizeDays(props.days), [props.days]);" },
      { t: "add", old: null, new: 43, text: "const tz = useTimezone();" },
    ],
  ],
};

describe("2. side-by-side diff next to unified", () => {
  it("pairs the removed line with the first added one and pads the shorter side", () => {
    const rows = splitRows(DIFF.hunks[0]!);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ t: "pair", left: { t: "ctx" }, right: { t: "ctx" } });
    expect(rows[1]).toMatchObject({ t: "pair", left: { t: "del", old: 42 }, right: { t: "add", new: 42 } });
    expect(rows[2]).toMatchObject({ t: "pair", left: null, right: { t: "add", new: 43 } });
  });

  it("unified by default; the header's Split button switches every diff to two columns", () => {
    render(<NewDiffBox diff={DIFF} />);
    expect(screen.getByTestId("nc-diff").getAttribute("data-layout")).toBe("unified");
    expect(screen.getAllByTestId("nc-diff-line")).toHaveLength(4);
    expect(screen.queryByTestId("nc-diff-split-line")).toBeNull();
    fireEvent.click(screen.getByTestId("nc-diff-split"));
    expect(screen.getByTestId("nc-diff").getAttribute("data-layout")).toBe("split");
    const lines = screen.getAllByTestId("nc-diff-split-line");
    expect(lines).toHaveLength(3);
    // The changed pair: old text tinted as removed on the left, new text as added on the right.
    const cells = lines[1]!.querySelectorAll(".x");
    expect(cells[0]!.className).toContain("d");
    expect(cells[0]!.textContent).toBe("const days = props.days;");
    expect(cells[1]!.className).toContain("a");
    expect(useMessageStyleStore.getState().diffLayout).toBe("split");
    expect(screen.getByTestId("nc-diff-split").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("3. readable labels in the Start tab", () => {
  it("names Claude Code's attachments in words", () => {
    expect(loadTitle("total_tokens_reminder")).toBe("Token budget reminder");
    expect(loadTitle("environment")).toBe("Environment info");
    expect(loadTitle("system-reminder")).toBe("System reminder");
    expect(loadTitle("hook PostToolUse")).toBe("Hook PostToolUse");
    expect(loadTitle("some_new_attachment")).toBe("Some new attachment");
  });

  // The panel prints these words in its start breakdown: ContextPanelLedger.t1838.test.tsx (SPEC v2).
});

