// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { ResumeViewer, blockAsMarkdown, formatRole, formatTimestamp } from "../session/ResumeViewer";
import type { TranscriptBlock } from "@/lib/tauri";

const block = (b: Partial<TranscriptBlock>): TranscriptBlock => b as TranscriptBlock;

describe("blockAsMarkdown", () => {
  it("returns text blocks verbatim", () => {
    expect(blockAsMarkdown(block({ kind: "text", text: "hello world" }))).toBe("hello world");
  });

  it("labels thinking blocks", () => {
    expect(blockAsMarkdown(block({ kind: "thinking", text: "reasoning" }))).toBe(
      "_(thinking)_\n\nreasoning",
    );
  });

  // Visual audit r2 R5 (s852): the argument that says what the call does, not its JSON.
  it("formats a tool_use as its name and the argument that says what it does", () => {
    expect(
      blockAsMarkdown(block({ kind: "tool_use", tool_name: "Read", tool_input: { path: "x" } })),
    ).toBe("`Read` `x`");
    expect(
      blockAsMarkdown(
        block({ kind: "tool_use", tool_name: "Bash", tool_input: { command: "find Assets -type d", description: "Find dirs" } }),
      ),
    ).toBe("`Bash` `find Assets -type d`");
  });

  it("falls back to the JSON input when no known argument is there", () => {
    expect(
      blockAsMarkdown(block({ kind: "tool_use", tool_name: "Custom", tool_input: { n: 3 } })),
    ).toBe('`Custom` → `{"n":3}`');
  });

  it("fences tool_result content and truncates beyond 800 chars", () => {
    const long = "a".repeat(850);
    const out = blockAsMarkdown(block({ kind: "tool_result", tool_result_content: long }));
    expect(out.startsWith("```")).toBe(true);
    expect(out).toContain("…");
    expect(out.length).toBeLessThan(850); // truncated
  });

  it("returns empty string for an empty/unknown block", () => {
    expect(blockAsMarkdown(block({ kind: "text" }))).toBe("");
    expect(blockAsMarkdown(block({ kind: "weird" as unknown as TranscriptBlock["kind"] }))).toBe("");
  });
});

describe("formatRole", () => {
  it("maps known roles to display labels", () => {
    expect(formatRole("user").label).toBe("You");
    expect(formatRole("assistant").label).toBe("Claude");
    expect(formatRole("system").label).toBe("system");
  });
  it("passes unknown roles through as the label", () => {
    expect(formatRole("tool").label).toBe("tool");
  });
  it("always returns a color", () => {
    expect(formatRole("user").color).toBeTruthy();
    expect(formatRole("anything").color).toBeTruthy();
  });
});

describe("formatTimestamp", () => {
  it("returns empty for null or invalid input", () => {
    expect(formatTimestamp(null)).toBe("");
    expect(formatTimestamp("not-a-date")).toBe("");
  });
  it("formats a valid ISO timestamp to a localized string", () => {
    const out = formatTimestamp("2026-05-29T14:30:00Z");
    expect(out.length).toBeGreaterThan(0);
    expect(out).toMatch(/\d/);
  });
});

// T1791 (s847): the shim `MarkdownRenderer` is gone and the viewer renders through
// `claude/Markdown` directly. Nothing covered the preview BODY before, so the retarget could have
// silently rendered nothing. This renders the real Markdown component and reads the markup it
// produces (`**bold**` -> <strong>), which is the behaviour the shim used to be trusted for.
vi.mock("@/lib/tauri", () => ({
  readResumeTranscript: vi.fn(async () => [
    { role: "assistant", timestamp: null, blocks: [{ kind: "text", text: "**hello** preview" }] },
  ]),
}));

afterEach(cleanup);

describe("ResumeViewer body (T1791 — rendered by claude/Markdown, no shim)", () => {
  it("renders the transcript body as markdown", async () => {
    render(
      <ResumeViewer workingDir="/tmp/p" uuid="u-1" agentLabel="agent" onClose={() => {}} />,
    );
    await waitFor(() => expect(screen.getByText("hello").tagName).toBe("STRONG"));
    expect(screen.getAllByText(/preview/).length).toBeGreaterThan(0);
  });
});
