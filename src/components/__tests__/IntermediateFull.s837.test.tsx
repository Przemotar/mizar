// @vitest-environment jsdom
//
// s837 point 9 (owner, shot 3) — with Display "Show intermediate messages in full" ON, every
// intermediate assistant message still collapsed to a 💬 one-liner. MEASURED cause: the collapse
// was `collapseIntermediate || isBackground`, and StreamView passes `isBackground={!isActive}` —
// so in a grid every pane but the active one ignored the setting.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

import { Messages } from "@/components/claude/Messages";
import type { RenderedMessage } from "@/lib/claude-session";

const LONG = "The first intermediate paragraph, long enough to be truncated by the one-liner.";

const messages: RenderedMessage[] = [
  {
    id: "m1",
    role: "user",
    timestamp: 1,
    finalized: true,
    contentBlocks: [{ type: "text", text: "go" }],
  },
  {
    id: "m2",
    role: "assistant",
    timestamp: 2,
    finalized: true,
    contentBlocks: [{ type: "text", text: LONG }],
  },
  {
    id: "m3",
    role: "assistant",
    timestamp: 3,
    finalized: true,
    contentBlocks: [{ type: "text", text: "the final answer" }],
  },
] as unknown as RenderedMessage[];

function renderPane(isBackground: boolean) {
  return render(
    <Messages messages={messages} verbose={false} isBackground={isBackground} />,
  );
}

afterEach(cleanup);

describe("intermediate messages are always in full (s837 point 9, B168)", () => {
  it("renders the intermediate message in full in a BACKGROUND pane too", () => {
    const { container } = renderPane(true);
    expect(container.textContent).toContain(LONG);
    expect(container.querySelector("button[title*='intermediate message']")).toBeNull();
  });
});
