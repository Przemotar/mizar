// @vitest-environment jsdom
//
// s836 point M (owner, 21:51) - two lines reading "edited /.../card.md" sat under HIS bubble, as
// if he had made those edits. They are Claude Code's own note that a file it had read changed on
// disk (`<system-reminder>` "Note: ... changed on disk since you last read it", delivered as an
// `edited_text_file` attachment carrying {filename, snippet}).
//
// So: a muted one-line SYSTEM note, outside every bubble, no pencil, the basename on the line and
// the full path in the tooltip.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import type { RenderedMessage } from "@/lib/claude-session";

const FULL_PATH = "/tmp/lorem/results/2026-09-14-card.md";

const messages: RenderedMessage[] = [
  {
    id: "u-1",
    role: "user",
    contentBlocks: [{ type: "text", text: "check this once more" }],
    timestamp: 1_000,
    finalized: true,
  },
  {
    id: "sys-1",
    role: "system",
    contentBlocks: [
      { type: "system", text: `file changed on disk: ${FULL_PATH.split("/").pop()}`, title: FULL_PATH },
    ],
    timestamp: 1_100,
    finalized: true,
  },
] as unknown as RenderedMessage[];

afterEach(cleanup);

describe("the file-change note", () => {
  it("THE CASE: it is a system line, not something inside his bubble", () => {
    const { container } = render(<Messages messages={messages} />);
    const note = screen.getByTestId("system-note");
    expect(note.textContent).toBe("file changed on disk: 2026-09-14-card.md");
    // outside the user bubble
    const bubble = container.querySelector(".lc-user-msg");
    expect(bubble).toBeTruthy();
    expect(bubble!.contains(note)).toBe(false);
    expect(bubble!.textContent).not.toContain("changed on disk");
  });

  it("carries the full path in its tooltip and no pencil on the line", () => {
    render(<Messages messages={messages} />);
    const note = screen.getByTestId("system-note");
    expect(note.getAttribute("title")).toBe(FULL_PATH);
    expect(note.textContent).not.toContain("✎");
    expect(note.textContent).not.toContain(FULL_PATH);
  });

  it("is drawn muted - it is the launcher talking, not the conversation", () => {
    render(<Messages messages={messages} />);
    const note = screen.getByTestId("system-note") as HTMLElement;
    expect(note.style.color).toContain("--fg-muted");
    expect(Number(note.style.opacity)).toBeLessThan(1);
  });
});
