// @vitest-environment jsdom
//
// s836 point R (owner, 22:05) - the card's named acceptance.
//
// What he saw collapsed: `Used -> Message to agent(<summary> -> <name>) -> message (1009 chars) ->
// Message queued...`. A character count and a delivery blurb, with the content invisible. A
// message to a worker and the brief a worker was spawned with are the two things that explain what
// it then did.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { SendMessageToolUI } from "@/components/claude/tools/SendMessageToolUI";
import { AgentToolUI } from "@/components/claude/tools/AgentToolUI";
import { AgentDirectoryContext, PaneSessionContext } from "@/components/claude/pane-session-context";
import { buildAgentDirectory } from "@/lib/agent-directory";
import { dispatchPreview, DISPATCH_PREVIEW_CHARS } from "@/components/claude/tools/DispatchFold";
import type { RenderedMessage } from "@/lib/claude-session";

const AGENT_ID = "a834b404147899069";

/** Exactly 1009 characters, the length from his screenshot. */
const MESSAGE = `Point K is done and pushed. ${"Another paragraph of the message body for the worker. ".repeat(
  24,
)}`.slice(0, 1009).padEnd(1009, ".");

const INPUT = {
  to: AGENT_ID,
  recipient: AGENT_ID,
  summary: "Round 3: points K, L, M, J",
  message: MESSAGE,
  content: `${MESSAGE.slice(0, 48)}…`,
  type: "message",
};

const RESULT = {
  content: JSON.stringify({
    success: true,
    message: `Message queued for delivery to ${AGENT_ID} at its next tool round.`,
  }),
  isError: false,
};

const dispatchMessages: RenderedMessage[] = [
  {
    id: "m1",
    role: "assistant",
    timestamp: 1,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId: "toolu_1",
        toolName: "Agent",
        input: {
          description: "Launcher round 3 worker",
          subagent_type: "general-purpose",
          model: "opus",
          run_in_background: true,
          prompt: MESSAGE,
        },
        result: {
          content: "Async agent launched successfully.",
          isError: false,
          meta: { agentId: AGENT_ID },
        },
      },
    ],
  },
] as unknown as RenderedMessage[];

/** T1899: the mode is per session, so the fold renders inside one. */
const FOLD_SESSION = "s-fold";

afterEach(() => {
  cleanup();
});

describe("a 1009-character message to a worker", () => {
  const renderIt = () =>
    render(
      <PaneSessionContext.Provider value={FOLD_SESSION}>
        <AgentDirectoryContext.Provider value={buildAgentDirectory(dispatchMessages)}>
          <SendMessageToolUI input={INPUT} result={RESULT} />
        </AgentDirectoryContext.Provider>
      </PaneSessionContext.Provider>,
    );

  it("THE CASE: header names kind + task, the preview is ~120 chars, the click opens all 1009", () => {
    expect(MESSAGE.length).toBe(1009);
    renderIt();
    expect(screen.getByTestId("dispatch-fold-header").textContent).toContain("Message to");
    expect(screen.getByTestId("dispatch-fold-who").textContent).toBe(
      "general-purpose · Launcher round 3 worker",
    );
    const preview = screen.getByTestId("dispatch-fold-preview").textContent ?? "";
    expect(preview.length).toBeLessThanOrEqual(DISPATCH_PREVIEW_CHARS + 1);
    expect(preview.endsWith("…")).toBe(true);
    expect(preview).toContain("Point K is done");

    fireEvent.click(screen.getByTestId("dispatch-fold-toggle"));
    const body = screen.getByTestId("dispatch-fold-body").textContent ?? "";
    expect(body).toContain(MESSAGE.slice(0, 60));
    expect(body).toContain(MESSAGE.slice(-40));
    // opened, the preview is gone - one copy of the text on screen, not two
    expect(screen.queryByTestId("dispatch-fold-preview")).toBeNull();
  });

  it("carries ONE status line under it", () => {
    renderIt();
    const lines = screen.getAllByTestId("dispatch-fold-status");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.textContent).toContain("at its next tool round");
  });

  it("draws no size chip (B264: the Debug usage view that added it is gone)", () => {
    renderIt();
    expect(screen.queryByTestId("dispatch-fold-size")).toBeNull();
  });
});

describe("a spawn uses the SAME component", () => {
  it("one testid, the other header", () => {
    render(
      <AgentToolUI
        input={{
          description: "Launcher round 3 worker",
          subagent_type: "general-purpose",
          model: "opus",
          prompt: MESSAGE,
        }}
        result={{ content: "done", isError: false, meta: { agentId: AGENT_ID } }}
      />,
    );
    expect(screen.getAllByTestId("dispatch-fold")).toHaveLength(1);
    expect(screen.getByTestId("dispatch-fold-header").textContent).toContain("Spawned");
    expect(screen.getByTestId("dispatch-fold-who").textContent).toBe(
      "general-purpose · Launcher round 3 worker",
    );
    expect(screen.getByTestId("dispatch-fold-preview").textContent).toContain(
      "Point K is done",
    );
    fireEvent.click(screen.getByTestId("dispatch-fold-toggle"));
    expect(screen.getByTestId("dispatch-fold-body").textContent).toContain(MESSAGE.slice(-40));
  });
});

describe("dispatchPreview", () => {
  it("flattens the newlines and marks the cut", () => {
    expect(dispatchPreview("a\n\n  b  \nc")).toBe("a b c");
    const long = "x".repeat(400);
    const cut = dispatchPreview(long);
    expect(cut.length).toBe(DISPATCH_PREVIEW_CHARS + 1);
    expect(cut.endsWith("…")).toBe(true);
  });
});
