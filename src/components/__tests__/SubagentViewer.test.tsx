// @vitest-environment jsdom
//
// T1736 (s829) — the viewer itself: one fixture per state the card names, and the T254 invariant
// (the session pane is never remounted by a round trip into a subagent and back).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import type { TranscriptMessage } from "@/lib/tauri";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** One rule of shell.css, from its selector to its closing brace. */
function cssRule(sel: string): string {
  const css = readFileSync(join(__dirname, "..", "..", "shell.css"), "utf8");
  const i = css.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

// `Messages` virtualizes through react-virtuoso, which needs a ResizeObserver; jsdom has none.
// A no-op stub is enough — the assertions below are about WHICH messages render, not about
// measurement, and Virtuoso falls back to rendering its items when it is never told a size.
// `Messages` virtualizes through react-virtuoso, which lays out to nothing under jsdom (everything
// measures 0×0, so the list decides no item is on screen). The claim under test is that the viewer
// feeds the launcher's OWN renderer the parsed turns — which the mock below asserts directly, while
// the real import in `SubagentViewer.tsx` is what makes it the same component the main pane uses.
// A no-op ResizeObserver keeps Virtuoso from throwing in the tests that do not mock it.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;

vi.mock("@/components/claude/Messages", () => ({
  Messages: (props: { messages: { contentBlocks: { type: string; text?: string }[] }[] }) => (
    <div data-testid="messages-stub">
      {props.messages.map((m, i) => (
        <div key={i}>{m.contentBlocks.map((b) => b.text ?? "").join(" ")}</div>
      ))}
    </div>
  ),
}));

const transcripts = vi.fn();
const entriesFn = vi.fn(async () => []);
const openWindow = vi.fn(async () => "detached_subagent_x");

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: (...a: unknown[]) => transcripts(...a),
  listSubagents: (...a: unknown[]) => entriesFn(...(a as [])),
}));
vi.mock("@/lib/subagent-window", () => ({
  openSubagentWindow: (...a: unknown[]) => openWindow(...(a as [])),
  subagentWindowLabel: (id: string) => `detached_subagent_${id}`,
  subagentWindowUrl: () => "index.html?subagent=x&parent=y",
}));

import {
  SubagentConversation,
  SubagentViewerOverlay,
  __resetSubagentCacheForTests,
  type SubagentTarget,
} from "@/components/claude/SubagentViewer";
import { SUBAGENT_TRANSCRIPT_NOT_FOUND } from "@/lib/subagent-view";

const TARGET: SubagentTarget = {
  parentSessionId: "7da471fb-b497-4ab2-bc08-0fe2ea9a4c1e",
  agentId: "a81a545172327635e",
  title: "Worker J: subagent viewer",
  agentType: "general-purpose",
  state: "running",
};

/** Line shapes copied from a real subagent transcript on this machine (s829 measurement). */
function msg(role: string, text: string): TranscriptMessage {
  return {
    role,
    timestamp: "2026-09-12T19:15:27.666Z",
    blocks: [
      {
        kind: "text",
        text,
        tool_use_id: null,
        tool_name: null,
        tool_input: null,
        tool_result_content: null,
        is_error: null,
      } as TranscriptMessage["blocks"][number],
    ],
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // s835: the viewer keeps the last state per agent so REOPENING paints at once. That cache is
  // module-level and therefore outlives a single case — clear it, or a later case inherits an
  // earlier one's content and never reaches the state it is written to pin.
  __resetSubagentCacheForTests();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  transcripts.mockReset();
  openWindow.mockClear();
});

describe("SubagentConversation — one fixture per state", () => {
  it("RUNNING: renders the subagent's turns with the launcher's own renderer", async () => {
    transcripts.mockResolvedValue({
      agent_id: "a81a545172327635e",
      path: "/tmp/.claude/projects/p/7da4/subagents/agent-a81a545172327635e.jsonl",
      messages: [msg("user", "Worker J brief"), msg("assistant", "Reading the card.")],
      agent_type: "general-purpose",
      description: "Worker J: subagent viewer",
      model: "claude-opus-5",
      last_activity_ms: 1_757_700_000_000,
    });
    render(<SubagentConversation target={TARGET} />);
    expect(await screen.findByText(/Reading the card/)).toBeTruthy();
  });

  it("B171 3b: the meta line shows a fact once - not the type and description the header carries", async () => {
    transcripts.mockResolvedValue({
      agent_id: "a81a545172327635e",
      path: "/x.jsonl",
      messages: [msg("assistant", "Reading the card.")],
      agent_type: "general-purpose",
      description: "Worker J: subagent viewer",
      model: "claude-opus-5",
      last_activity_ms: null,
    });
    render(<SubagentConversation target={TARGET} />);
    const meta = await screen.findByTestId("subagent-viewer-meta");
    expect(meta.textContent).not.toContain("general-purpose");
    expect(meta.textContent).not.toContain("Worker J");
    expect(meta.textContent).toMatch(/opus/i);
    cleanup();
    __resetSubagentCacheForTests();
    // a type or description the header does NOT show stays on the meta line
    render(<SubagentConversation target={{ ...TARGET, agentType: null, title: "a81a545172327635e" }} />);
    const meta2 = await screen.findByTestId("subagent-viewer-meta");
    expect(meta2.textContent).toContain("general-purpose");
    expect(meta2.textContent).toContain("Worker J: subagent viewer");
  });

  it("NO TRANSCRIPT YET: says so instead of showing an empty conversation", async () => {
    transcripts.mockRejectedValue(
      new Error(`${SUBAGENT_TRANSCRIPT_NOT_FOUND} no transcript at /x/agent-new.jsonl`),
    );
    render(<SubagentConversation target={TARGET} />);
    expect(await screen.findByTestId("subagent-pending")).toBeTruthy();
    // and it is NOT an error — the state is transient by design.
    expect(screen.queryByText(/SUBAGENT_TRANSCRIPT_NOT_FOUND/)).toBeNull();
  });

  it("a REAL failure surfaces verbatim, not as 'no transcript'", async () => {
    transcripts.mockRejectedValue(new Error("read /x.jsonl: permission denied"));
    render(<SubagentConversation target={TARGET} />);
    expect(await screen.findByText(/permission denied/)).toBeTruthy();
    expect(screen.queryByTestId("subagent-pending")).toBeNull();
  });

  it("FINISHED / FAILED render the same way — the viewer shows the conversation, the header the state", async () => {
    transcripts.mockResolvedValue({
      agent_id: "x",
      path: "/x.jsonl",
      messages: [msg("assistant", "Done: 12 rows.")],
      agent_type: "Explore",
      description: "Map backlog",
      model: null,
      last_activity_ms: null,
    });
    render(<SubagentViewerOverlay target={{ ...TARGET, state: "failed" }} onClose={() => {}} />);
    expect(await screen.findByText(/Done: 12 rows/)).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
  });

  it("re-reads on the poll interval — a running agent's newest turn appears without a click", async () => {
    transcripts.mockResolvedValueOnce({
      agent_id: "x",
      path: "/x.jsonl",
      messages: [msg("assistant", "first turn")],
      agent_type: null,
      description: null,
      model: null,
      last_activity_ms: null,
    });
    render(<SubagentConversation target={TARGET} />);
    expect(await screen.findByText(/first turn/)).toBeTruthy();
    transcripts.mockResolvedValue({
      agent_id: "x",
      path: "/x.jsonl",
      messages: [msg("assistant", "first turn"), msg("assistant", "second turn")],
      agent_type: null,
      description: null,
      model: null,
      last_activity_ms: null,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText(/second turn/)).toBeTruthy();
  });
});

describe("SubagentViewerOverlay — the switch, and the way back", () => {
  beforeEach(() => {
    transcripts.mockResolvedValue({
      agent_id: "x",
      path: "/x.jsonl",
      messages: [msg("assistant", "working")],
      agent_type: "general-purpose",
      description: "Worker J: subagent viewer",
      model: null,
      last_activity_ms: null,
    });
  });

  it("marks the pane unmistakably as 'inside a subagent'", () => {
    render(<SubagentViewerOverlay target={TARGET} onClose={() => {}} />);
    const crumb = screen.getByTestId("subagent-breadcrumb");
    expect(crumb.textContent).toContain("session");
    expect(crumb.textContent).toContain("subagent");
    expect(crumb.textContent).toContain("Worker J: subagent viewer");
  });

  it("D8: the subagent's NAME has a width floor — the generic label yields to it, not the reverse", () => {
    // Measured at 820 px before this floor existed: the name rendered at ZERO width while
    // `general-purpose`, `running` and both buttons kept theirs, because the name was the only
    // flexible item in the row and absorbed the entire deficit. `innerText` still returned it,
    // so every DOM assertion passed and only a screenshot caught it (e2e measures the rect now:
    // 0 px → 123 px at the same width).
    //
    // jsdom has no layout engine, so what is nailed down here is the CONTRACT that produces the
    // pixels: a non-zero floor on the name, and a shrinkable, ellipsising agent-type beside it.
    //
    // B171 3b: the contract moved from inline styles to the batch-3b classes in shell.css, so it is
    // read from there (jsdom does not apply the stylesheet).
    render(<SubagentViewerOverlay target={TARGET} onClose={() => {}} />);
    const title = screen.getByTestId("subagent-breadcrumb-title") as HTMLElement;
    expect(title.textContent).toBe("Worker J: subagent viewer");
    expect(title.className).toBe("lc-subv-title");
    const titleRule = cssRule(".lc-subv-title");
    expect(parseFloat(/min-width:\s*([\d.]+)px/.exec(titleRule)?.[1] ?? "0")).toBeGreaterThan(0);
    expect(titleRule).toMatch(/text-overflow:\s*ellipsis/);

    const type = screen.getByTitle("general-purpose") as HTMLElement;
    expect(type.className).toBe("lc-subv-type");
    const typeRule = cssRule(".lc-subv-type");
    expect(typeRule).toMatch(/min-width:\s*0[;\s]/);
    expect(typeRule).toMatch(/flex:\s*0 1 auto/);
    expect(typeRule).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("Esc returns to the conversation", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("B12: a re-render with a new onClose does not take the caret from an input elsewhere", () => {
    // FAILS BEFORE: the caller passes `onClose` inline, the effect depended on it and called
    // `focus()` on every render, so any textarea in the launcher lost its caret once a second.
    const outside = document.createElement("textarea");
    document.body.appendChild(outside);
    const onClose = vi.fn();
    const { rerender } = render(<SubagentViewerOverlay target={TARGET} onClose={() => {}} />);
    outside.focus();
    expect(document.activeElement).toBe(outside);
    rerender(<SubagentViewerOverlay target={TARGET} onClose={onClose} />);
    expect(document.activeElement).toBe(outside);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled(); // Esc reaches the latest onClose
    outside.remove();
  });

  it("the back control returns too — the keyboard is not the only way out", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />);
    fireEvent.click(screen.getByText("back to main session"));
    expect(onClose).toHaveBeenCalled();
  });

  it("offers the same subagent in its own window", () => {
    const onOpen = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={() => {}} onOpenWindow={onOpen} />);
    // s836 point 14 / F8: the label became one glyph (it wrapped onto three lines in a narrow
    // panel); the sentence moved to the tooltip and the accessible name.
    fireEvent.click(screen.getByTestId("subagent-open-window"));
    expect(onOpen).toHaveBeenCalled();
  });
});
