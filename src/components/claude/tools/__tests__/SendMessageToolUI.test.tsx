// @vitest-environment jsdom
//
// s835 (owner ask) — a SendMessage call renders as a message to a worker, not as a list of field
// names. Every shape below is taken from this session's own transcript (CC 2.1.270): the input
// really does carry all six keys, and the result really is that JSON envelope.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { SendMessageToolUI, deliveryStatus } from "../SendMessageToolUI";
import { AgentDirectoryContext } from "../../pane-session-context";
import { buildAgentDirectory } from "@/lib/agent-directory";
import type { RenderedMessage } from "@/lib/claude-session";

const AGENT_ID = "ad7fac47be7b63f62";

const INPUT = {
  to: AGENT_ID,
  recipient: AGENT_ID,
  summary: "Add fix 7: quota gauge in top bar toggle",
  message: "FIX 7 added to your batch (owner request, s835, same commit contract): the session-limit gauge…",
  content: "FIX 7 added to your batch (owner request, s835, s…",
  type: "message",
};

const RESULT = {
  content: JSON.stringify({
    success: true,
    message: `Message queued for delivery to ${AGENT_ID} at its next tool round.`,
    pin: { id: AGENT_ID, name: AGENT_ID, ref: "e5cd87" },
  }),
  isError: false,
};

/** The dispatch that minted the id, as the transcript records it. */
const dispatchMessages: RenderedMessage[] = [
  {
    id: "m1",
    role: "assistant",
    timestamp: 1,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId: "toolu_014wd3TTouXXEUS7gbMkJ8jQ",
        toolName: "Agent",
        input: {
          description: "Launcher fix batch s835 worker",
          subagent_type: "general-purpose",
          model: "opus",
          run_in_background: true,
        },
        result: { content: "Async agent launched successfully.", isError: false, meta: { agentId: AGENT_ID } },
      },
    ],
  },
];

afterEach(cleanup);

describe("SendMessageToolUI", () => {
  // s836 point R (owner, 22:05): the card reads like the thinking fold - who it went to, the first
  // ~120 characters of what was said, the whole text one click away, and ONE status line.
  it("names the recipient as the tray does - kind and task, never the raw id", () => {
    render(
      <AgentDirectoryContext.Provider value={buildAgentDirectory(dispatchMessages)}>
        <SendMessageToolUI input={INPUT} result={RESULT} />
      </AgentDirectoryContext.Provider>,
    );
    const who = screen.getByTestId("dispatch-fold-who");
    expect(who.textContent).toBe("general-purpose \u00b7 Launcher fix batch s835 worker");
    expect(who.textContent).not.toContain(AGENT_ID);
    expect(who.getAttribute("title")).toContain(AGENT_ID);
  });

  it("says so when the transcript explains nothing - and STILL does not print the id", () => {
    render(<SendMessageToolUI input={INPUT} result={RESULT} />);
    const who = screen.getByTestId("dispatch-fold-who");
    expect(who.textContent).toBe("unknown agent");
    expect(who.getAttribute("title")).toContain("no dispatch naming it");
  });

  it("previews the message and opens the whole of it on click", () => {
    render(<SendMessageToolUI input={INPUT} result={RESULT} />);
    expect(screen.getByTestId("dispatch-fold-preview").textContent).toContain(
      "FIX 7 added to your batch",
    );
    expect(screen.queryByTestId("dispatch-fold-body")).toBeNull();
    fireEvent.click(screen.getByTestId("dispatch-fold-toggle"));
    expect(screen.getByTestId("dispatch-fold-body").textContent).toContain(
      "FIX 7 added to your batch",
    );
  });

  it("renders the delivery line as a sentence, never as the JSON envelope", () => {
    render(<SendMessageToolUI input={INPUT} result={RESULT} />);
    const line = screen.getByTestId("dispatch-fold-status");
    expect(line.textContent).toContain("queued for delivery");
    expect(line.textContent).not.toContain("{");
  });

  it("an error comes through verbatim", () => {
    render(
      <SendMessageToolUI input={INPUT} result={{ content: "no such agent: ad7f", isError: true }} />,
    );
    expect(screen.getByTestId("dispatch-fold-status").textContent).toBe("no such agent: ad7f");
  });
});

describe("deliveryStatus", () => {
  it("takes the envelope's own message", () => {
    expect(deliveryStatus(RESULT.content)).toContain("queued for delivery");
  });
  it("falls back to `success` with no message, and to the raw text when it is not JSON", () => {
    expect(deliveryStatus(JSON.stringify({ success: true }))).toBe("queued for delivery");
    expect(deliveryStatus("plain text answer")).toBe("plain text answer");
    expect(deliveryStatus("")).toBeNull();
    expect(deliveryStatus(undefined)).toBeNull();
  });
});
