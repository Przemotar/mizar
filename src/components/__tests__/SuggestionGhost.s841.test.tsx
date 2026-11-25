// @vitest-environment jsdom
//
// s841 point 1 (owner obs 17, third report) - Claude Code's suggested next message is drawn as
// GREY GHOST TEXT inside the launcher's composer, exactly where the CLI draws it, and Tab puts it
// in the field. It never appears in the field on its own, nothing is sent by Tab, and it never
// wears the amber "Unsent text in claude's terminal input" bar (that bar means "you left something
// behind", and he left nothing behind).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useSuggestionStore } from "@/stores/suggestionStore";
import type { Tab } from "@/stores/tabsStore";

const SESSION = { session_id: "s1", working_dir: "/tmp", agent_id: "worker" } as Tab["session"];
const TAB: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: SESSION,
};

const SUGGESTION = "Ok, I keep testing and will post the next observations";

beforeEach(() => {
  useSuggestionStore.setState({ bySession: {} });
  writeSession.mockClear();
});
afterEach(cleanup);

describe("the suggestion ghost", () => {
  it("is absent until Claude Code suggests something", () => {
    render(<PaneInput tab={TAB} />);
    expect(screen.queryByTestId("cc-suggestion-ghost")).toBeNull();
  });

  it("THE CASE: a suggestion shows as ghost text, and the field stays empty", () => {
    useSuggestionStore.getState().set("s1", SUGGESTION);
    render(<PaneInput tab={TAB} />);
    expect(screen.getByTestId("cc-suggestion-ghost").textContent).toContain(SUGGESTION);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("Tab puts it in the field and sends nothing", () => {
    useSuggestionStore.getState().set("s1", SUGGESTION);
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe(SUGGESTION);
    expect(writeSession).not.toHaveBeenCalled();
    // ...and the ghost gets out of the way once the text is in the field
    expect(screen.queryByTestId("cc-suggestion-ghost")).toBeNull();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(writeSession).toHaveBeenCalledWith("s1", SUGGESTION);
  });

  it("Tab does NOT hijack a field he is already typing in", () => {
    useSuggestionStore.getState().set("s1", SUGGESTION);
    render(<PaneInput tab={TAB} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "my own sentence" } });
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("my own sentence");
    expect(screen.queryByTestId("cc-suggestion-ghost")).toBeNull();
  });

  it("follows the CLI: a new suggestion replaces the old one, a cleared one disappears", () => {
    useSuggestionStore.getState().set("s1", SUGGESTION);
    render(<PaneInput tab={TAB} />);
    act(() => useSuggestionStore.getState().set("s1", "how about a different way?"));
    expect(screen.getByTestId("cc-suggestion-ghost").textContent).toContain(
      "how about a different way?",
    );
    act(() => useSuggestionStore.getState().set("s1", null));
    expect(screen.queryByTestId("cc-suggestion-ghost")).toBeNull();
  });
});
