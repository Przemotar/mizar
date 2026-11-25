// @vitest-environment jsdom
//
// s836 point 6 (owner decision + screenshot) — a message sent DURING a turn renders ONCE: his
// ordinary bubble with a small "sent mid-turn" note, never a separate full-width block plus a
// second bubble carrying the same sentence.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import {
  findDuplicateQueuedMessage,
  isDuplicateQueuedMessage,
  MID_TURN_LABEL,
} from "@/lib/queue-operation";
import { stripAttachmentPaths } from "@/lib/message-reducers";
import { useQueueStore } from "@/stores/queueStore";
import { UserTextMessage } from "@/components/claude/messages/UserTextMessage";

vi.mock("@/components/claude/Markdown", () => ({
  Markdown: ({ children }: { children: string }) => <span>{children}</span>,
}));

afterEach(cleanup);

describe("one element per mid-turn message (s836 point 6)", () => {
  const T = 1_700_000_000_000;

  it("the same text within the window is the same message", () => {
    expect(
      isDuplicateQueuedMessage([{ text: "check the tests too", timestamp: T }], {
        text: "check the tests too",
        timestamp: T + 1500,
      }),
    ).toBe(true);
  });

  it("whitespace differences do not make it a second message", () => {
    expect(
      isDuplicateQueuedMessage([{ text: "check  the\ntests too", timestamp: T }], {
        text: "check the tests too",
        timestamp: T + 100,
      }),
    ).toBe(true);
  });

  it("the SAME sentence minutes later is a genuine repeat, not a copy", () => {
    expect(
      isDuplicateQueuedMessage([{ text: "status?", timestamp: T }], {
        text: "status?",
        timestamp: T + 10 * 60_000,
      }),
    ).toBe(false);
  });

  it("different text is never deduped", () => {
    expect(
      isDuplicateQueuedMessage([{ text: "a", timestamp: T }], { text: "b", timestamp: T }),
    ).toBe(false);
  });
});

describe("the mid-turn bubble is HIS bubble with a note (s836 point 6)", () => {
  it("renders one bubble carrying the text and the small badge", () => {
    const { container } = render(
      <UserTextMessage text="sending this mid-turn" originLabel={MID_TURN_LABEL} />,
    );
    expect(screen.getByText("sending this mid-turn")).toBeTruthy();
    expect(screen.getByTestId("mid-turn-badge").textContent).toBe("sent mid-turn");
    // His voice: the right-hugging user bubble, not the full-width injected strip.
    const bubble = container.querySelector(".lc-user-msg") as HTMLElement;
    expect(bubble.style.marginLeft).toBe("auto");
    expect(bubble.style.border).toBe("");
    // The label appears ONCE (the strip used to print it as an uppercase header as well).
    expect(container.textContent!.match(/sent mid-turn/g)).toHaveLength(1);
  });

  // s837 point 25 (owner, 08:48) — a mid-turn message WITH A PASTED IMAGE drew two bubbles: one
  // with the raw temp path under his sentence, one with Claude Code's "[Image #13]" marker and the
  // badge. Both shapes below are verbatim from the transcript (line 1270 + the composer's payload).
  describe("a mid-turn message that carried a pasted image", () => {
    const T = 1_700_000_000_000;
    const typed ="And in the meantime I noticed I cannot start a second session on the worktree";
    const bubbleText = `${typed}\n\n/var/folders/r1/1d6fg4ks3nx6vpgyw5_k7kgc0000gn/T/claude-launcher-images/clipboard-1789455000000.png`;
    const enqueueText = `[Image #13]${typed}`;

    it("is one message, not two", () => {
      expect(
        isDuplicateQueuedMessage([{ text: bubbleText, timestamp: T }], {
          text: enqueueText,
          timestamp: T + 800,
        }),
      ).toBe(true);
      expect(
        findDuplicateQueuedMessage([{ text: bubbleText, timestamp: T }], {
          text: enqueueText,
          timestamp: T + 800,
        }),
      ).toBe(0);
    });

    it("a different message with an image is still its own message", () => {
      expect(
        isDuplicateQueuedMessage([{ text: bubbleText, timestamp: T }], {
          text: "[Image #14]something else entirely",
          timestamp: T + 800,
        }),
      ).toBe(false);
    });

    it("the bubble that stays prints what he typed, never the attachment path", () => {
      const paths = ["/var/folders/r1/1d6fg4ks3nx6vpgyw5_k7kgc0000gn/T/claude-launcher-images/clipboard-1789455000000.png"];
      const shown = stripAttachmentPaths(bubbleText, paths);
      expect(shown).toBe(typed);
      expect(shown).not.toMatch(/\/var\/folders/);
    });

    it("the queue carries those paths, so the bubble drawn at delivery can leave them out", () => {
      useQueueStore.getState().clearTab("tab-25");
      const paths = ["/tmp/claude-launcher-images/clipboard-1.png"];
      useQueueStore.getState().push("tab-25", `${typed}\n\n${paths[0]}`, "sess-1", "echo-1", paths);
      const [item] = useQueueStore.getState().get("tab-25");
      expect(item!.attachmentPaths).toEqual(paths);
      useQueueStore.getState().clearTab("tab-25");
    });
  });

  it("an ordinary injected turn still wears the machinery strip", () => {
    const { container } = render(
      <UserTextMessage text="system-reminder body" originLabel="injected context" />,
    );
    const bubble = container.querySelector(".lc-user-msg") as HTMLElement;
    expect(bubble.style.marginLeft).toBe("0px");
    expect(screen.queryByTestId("mid-turn-badge")).toBeNull();
  });
});
