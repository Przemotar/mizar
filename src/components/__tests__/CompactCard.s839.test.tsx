// @vitest-environment jsdom
//
// s839 obs 15 + 15b (owner) — what the pane draws for `/compact`.
//
// Before: a generic spinner while the terminal showed `· Compacting conversation… (20s)` with a
// bar, and afterwards nothing but a one-line note, while the terminal listed the files CC had
// re-read and offered `ctrl+o` for the summary — a keystroke that means nothing in a pane.
//
// Both screens below are driven by the data the live capture produced (`tui-fixtures/compact-*.txt`
// and `tests/fixtures/compact-records.jsonl`), not by hand-invented values.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import { CompactProgressRow } from "@/components/claude/SpinnerRow";
import type { RenderedMessage } from "@/lib/claude-session";
import type { CompactCardData } from "@/lib/compact-card";

afterEach(cleanup);

describe("the /compact progress row", () => {
  it("shows CC's own label, elapsed, bar and percent", () => {
    render(
      <CompactProgressRow
        progress={{ label: "Compacting conversation", elapsed: "17s", percent: 17, filled: 7, total: 40 }}
      />,
    );
    expect(screen.getByTestId("compact-progress-row").textContent).toContain("Compacting conversation");
    expect(screen.getByTestId("compact-progress-row").textContent).toContain("17s");
    expect(screen.getByTestId("compact-progress-row").textContent).toContain("17%");
    // The fill follows CC's OWN cells (7 of 40), not a re-derivation from the percentage.
    // B183 (20): the fill is scaled from the left (transform), not sized by width.
    expect(screen.getByTestId("compact-progress-fill").style.transform).toBe("scaleX(0.18)");
  });

  it("draws the row CC prints before it starts reporting a time, with no invented elapsed", () => {
    render(
      <CompactProgressRow
        progress={{ label: "Compacting conversation", elapsed: null, percent: 0, filled: 0, total: 40 }}
      />,
    );
    const text = screen.getByTestId("compact-progress-row").textContent ?? "";
    expect(text).toContain("Compacting conversation");
    expect(text).toMatch(/0%/);
    expect(text, "no parenthetical when CC printed none").not.toMatch(/\(\d/);
  });
});

describe("the post-compact card", () => {
  const data: CompactCardData = {
    label: "Conversation compacted",
    trigger: "manual",
    preTokens: 30914,
    postTokens: 4393,
    files: [
      { path: "poem.txt", lines: 286, kind: "read" },
      { path: "tools/render.py", lines: null, kind: "referenced" },
    ],
    summary: "This session is being continued from a previous conversation…",
  };
  const messages: RenderedMessage[] = [
    { id: "c-1", role: "system", contentBlocks: [{ type: "compact", data }], timestamp: 1_000, finalized: true },
  ];

  it("renders the Compacted header and one row per file, re-read or referenced", () => {
    render(<Messages messages={messages} />);
    const card = screen.getByTestId("compact-card");
    expect(card.textContent).toContain("Conversation compacted");
    expect(card.textContent).toContain("manual");
    const rows = screen.getAllByTestId("compact-file-row").map((r) => r.textContent);
    expect(rows[0]).toContain("Read");
    expect(rows[0]).toContain("poem.txt");
    expect(rows[0]).toContain("286 lines");
    expect(rows[1]).toContain("Referenced file");
    expect(rows[1]).toContain("tools/render.py");
    expect(rows[1], "CC carries no count for a referenced file — printing one would invent it").not.toContain(
      "lines",
    );
  });

  it("offers the summary from the transcript instead of the terminal's ctrl+o hint", () => {
    render(<Messages messages={messages} />);
    expect(screen.getByTestId("compact-card").textContent).not.toContain("ctrl+o");
    expect(screen.queryByTestId("compact-summary")).toBeNull();
    fireEvent.click(screen.getByTestId("compact-show-summary"));
    expect(screen.getByTestId("compact-summary").textContent).toContain("continued from a previous conversation");
  });

  it("offers nothing to show when the transcript carried no summary", () => {
    render(<Messages messages={[{ ...messages[0]!, contentBlocks: [{ type: "compact", data: { ...data, summary: null } }] }]} />);
    expect(screen.queryByTestId("compact-show-summary")).toBeNull();
  });
});

// B181: Claude Code 2.1.299 compacts a 200K+ conversation left idle ~54 min (`trigger: "idle"`).
// The card says it happened while he was away, and how to get the full conversation back.
describe("B181: the card of a compaction while idle", () => {
  const idle: CompactCardData = {
    label: "Conversation compacted",
    trigger: "idle",
    preTokens: 212_400,
    postTokens: 18_900,
    files: [],
    summary: "This session is being continued from a previous conversation…",
  };
  const one = (d: CompactCardData): RenderedMessage[] => [
    { id: "c-idle", role: "system", contentBlocks: [{ type: "compact", data: d }], timestamp: 1_000, finalized: true },
  ];

  it("says while idle and points to /rewind", () => {
    render(<Messages messages={one(idle)} />);
    const card = screen.getByTestId("compact-card");
    expect(card.textContent).toContain("· while idle");
    expect(card.textContent).not.toMatch(/· idle\b/);
    const note = screen.getByTestId("compact-idle-note").textContent ?? "";
    expect(note).toContain("/rewind");
    expect(note).toContain("prompt cache expired");
  });

  it("keeps the note off a manual or automatic compaction", () => {
    render(<Messages messages={one({ ...idle, trigger: "auto" })} />);
    expect(screen.getByTestId("compact-card").textContent).toContain("· automatic");
    expect(screen.queryByTestId("compact-idle-note")).toBeNull();
    cleanup();
    render(<Messages messages={one({ ...idle, trigger: "manual" })} />);
    expect(screen.queryByTestId("compact-idle-note")).toBeNull();
  });
});
