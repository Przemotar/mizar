// @vitest-environment jsdom
//
// s837 point 12 (owner, 07:11) — Cmd+V of ordinary text landed as an ATTACHMENT CHIP instead of
// text in the composer. MEASURED cause: the smart-paste threshold (T1402: over 2 000 characters OR
// more than 25 lines) wrote the text to a snippet file and attached its path. His decision: text is
// always inline, at any length; attachments are for images and files only.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const invoke = vi.fn().mockResolvedValue([]);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { PaneInput } from "../pane-input/PaneInput";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-paste",
  agentId: "a",
  label: "a",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp" } as Tab["session"],
};

function pasteText(text: string) {
  const textarea = screen.getByRole("textbox");
  const event = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
    clipboardData: unknown;
  };
  event.clipboardData = {
    items: [],
    getData: (kind: string) => (kind === "text" ? text : ""),
  };
  fireEvent(textarea, event);
  return event;
}

afterEach(() => {
  cleanup();
  useAttachmentsStore.getState().clear(TAB.tabId);
  invoke.mockClear();
});

describe("pasting plain text (s837 point 12)", () => {
  for (const [label, text] of [
    ["20 characters", "x".repeat(20)],
    ["5 000 characters", "y".repeat(5000)],
    ["40 lines", Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n")],
  ] as const) {
    it(`${label}: stays in the composer, attaches nothing`, () => {
      render(<PaneInput tab={TAB} />);
      const event = pasteText(text);
      // The browser's own insert does the work: the handler must not cancel the paste…
      expect(event.defaultPrevented).toBe(false);
      // …must not write a snippet file…
      expect(invoke.mock.calls.some(([cmd]) => cmd === "write_paste_snippet")).toBe(false);
      // …and must not add a chip.
      expect(useAttachmentsStore.getState().forTab(TAB.tabId)).toHaveLength(0);
    });
  }
});
