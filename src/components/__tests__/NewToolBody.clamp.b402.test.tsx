// @vitest-environment jsdom
//
// B402 (owner 2026-11-01, two shots against Claude Code): expanding a command that changed files
// showed the whole command (a heredoc) and its whole output before the diff. Now the command shows
// two lines ending in "…" and, next to a diff, the output three lines; a click shows each in full.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NewToolBody, LEAD_LINE_CAP, OUT_LINE_CAP_WITH_DIFF } from "@/components/conversation/NewToolBody";
import type { ToolBlock } from "@/lib/conversation-new";

afterEach(cleanup);

const command = ["sed -i '57d' CLAUDE.md && cat >> docs/decisions-log.md <<'EOF'", ...Array.from({ length: 10 }, (_, i) => `- note line ${i + 1}`), "EOF"].join("\n");
const output = Array.from({ length: 10 }, (_, i) => `output ${i + 1}`).join("\n");
const diff = {
  files: [{ filePath: "/mock/alpha/CLAUDE.md", hunks: [{ oldStart: 57, oldLines: 1, newStart: 57, newLines: 0, lines: ["-10. **Session end:** old rule"] }] }],
};
const block = (withDiff: boolean): ToolBlock => ({
  type: "tool_use",
  toolUseId: "tu_b402",
  toolName: "Bash",
  input: { command, description: "Drop rule 10 and log it" },
  result: { content: output, isError: false, meta: withDiff ? { bashEditDiff: diff } : undefined },
});

describe("B402 - the command and its output stay short in front of the diff", () => {
  it("two command lines and three output lines, then the diff; clicks show the rest", () => {
    render(<NewToolBody block={block(true)} />);
    const lead = screen.getByTestId("nc-lead").textContent ?? "";
    expect(lead.split("\n")).toHaveLength(LEAD_LINE_CAP);
    expect(lead.trimEnd().endsWith("…")).toBe(true);
    expect(screen.getByTestId("nc-lead-more").textContent).toBe("show command (12 lines)");
    const box = screen.getByTestId("nc-out").textContent ?? "";
    expect(box).toContain(`output ${OUT_LINE_CAP_WITH_DIFF}`);
    expect(box).not.toContain(`output ${OUT_LINE_CAP_WITH_DIFF + 1}`);
    expect(screen.getByTestId("nc-out-more").textContent).toBe("show all (10 lines)");
    expect(document.body.textContent).toContain("CLAUDE.md");
    fireEvent.click(screen.getByTestId("nc-lead-more"));
    expect(screen.getByTestId("nc-lead").textContent).toBe(command);
    fireEvent.click(screen.getByTestId("nc-out-more"));
    expect(screen.getByTestId("nc-out").textContent).toContain("output 10");
  });

  it("without a diff the output keeps its longer cap (only the command is clamped)", () => {
    render(<NewToolBody block={block(false)} />);
    expect(screen.getByTestId("nc-out").textContent).toContain("output 10");
    expect(screen.queryByTestId("nc-out-more")).toBeNull();
    expect(screen.getByTestId("nc-lead-more")).toBeTruthy();
  });
});
