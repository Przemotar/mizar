// @vitest-environment jsdom
//
// Covers AgentToolUI — how a Task (subagent) tool-call renders in the transcript:
// description + [subagent_type] header, the running placeholder, error content, and
// the success result (markdown, incl. array-content joining). findBy* for the result
// body because it goes through the throttled Markdown renderer.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { AgentToolUI } from "../AgentToolUI";

afterEach(cleanup);

describe("AgentToolUI (Task/subagent render — T630 coverage)", () => {
  it("shows the description and the subagent type", () => {
    const { container } = render(
      <AgentToolUI input={{ description: "audit the spawn path", subagent_type: "explore" }} />,
    );
    expect(container.textContent).toContain("audit the spawn path");
    expect(container.textContent).toContain("[explore]");
  });

  it("shows a running placeholder before a result arrives", () => {
    const { container } = render(
      <AgentToolUI input={{ description: "work", prompt: "do the thing" }} />,
    );
    expect(container.textContent).toContain("Subagent running…");
  });

  it("renders the error content when the result is an error", () => {
    const { container } = render(
      <AgentToolUI input={{ description: "x" }} result={{ content: "subagent crashed", isError: true }} />,
    );
    expect(container.textContent).toContain("subagent crashed");
  });

  it("renders a successful string result via markdown", async () => {
    const { findByText } = render(
      <AgentToolUI input={{ description: "x" }} result={{ content: "All done here", isError: false }} />,
    );
    expect(await findByText("All done here")).toBeTruthy();
  });

  // s835 (owner): the card showed neither the model nor the brief, so a dispatch could not be
  // reviewed from the transcript. Input shape measured on this session's jsonl (CC 2.1.270).
  it("names the model, and says `inherited` when the dispatch named none", () => {
    const { unmount } = render(
      <AgentToolUI
        input={{ description: "Launcher fix batch s835 worker", subagent_type: "general-purpose", model: "opus" }}
      />,
    );
    expect(screen.getByTestId("agent-model").textContent).toBe("opus");
    unmount();
    render(<AgentToolUI input={{ description: "no model named" }} />);
    const inherited = screen.getByTestId("agent-model");
    expect(inherited.textContent).toBe("inherited");
    expect(inherited.getAttribute("title")).toContain("inherits");
  });

  it("chips the dispatch's own flags — background and isolation — and only when they are set", () => {
    const { unmount } = render(
      <AgentToolUI input={{ description: "x", run_in_background: true, isolation: "worktree" }} />,
    );
    expect(screen.getByTestId("agent-background")).toBeTruthy();
    expect(screen.getByTestId("agent-isolation").textContent).toBe("worktree");
    unmount();
    render(<AgentToolUI input={{ description: "x" }} />);
    expect(screen.queryByTestId("agent-background")).toBeNull();
    expect(screen.queryByTestId("agent-isolation")).toBeNull();
  });

  it("carries the starting brief, collapsed, and opens it on click", () => {
    render(<AgentToolUI input={{ description: "x", prompt: "You are a build worker for the launcher…" }} />);
    expect(screen.queryByTestId("dispatch-fold-body")).toBeNull();
    fireEvent.click(screen.getByTestId("dispatch-fold-toggle"));
    expect(screen.getByTestId("dispatch-fold-body").textContent).toContain("You are a build worker");
  });

  it("the brief stays available AFTER the result arrives (reviewing a finished dispatch)", () => {
    render(
      <AgentToolUI
        input={{ description: "x", prompt: "the brief" }}
        result={{ content: "done", isError: false }}
      />,
    );
    expect(screen.getByTestId("dispatch-fold-toggle")).toBeTruthy();
  });

  it("joins array-shaped result content", async () => {
    const { findByText } = render(
      <AgentToolUI
        input={{ description: "x" }}
        result={{ content: [{ text: "first chunk" }, { text: "second chunk" }], isError: false }}
      />,
    );
    expect(await findByText(/first chunk/)).toBeTruthy();
    expect(await findByText(/second chunk/)).toBeTruthy();
  });
});
