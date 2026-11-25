// @vitest-environment jsdom
//
// B209: the Context panel's Requests view reads Claude Code's request records (2.1.300+): the last
// request's parameters and the size of the system prompt and tools it carried, the count per
// source, and the recent requests with a new prompt / tool set marked.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const log = {
  total: 3,
  recent: [
    { timestamp: "2026-10-18T17:00:00Z", source: "repl_main_thread", model: "claude-opus-5-5", effort: "high", max_tokens: 128000, thinking: "adaptive / summarized", betas: 17, version: "2.1.302", shape_hash: "h1", shape_changed: false },
    { timestamp: "2026-10-18T17:01:00Z", source: "compact", model: "claude-haiku-5-5", effort: null, max_tokens: null, thinking: null, betas: 0, version: "2.1.302", shape_hash: "h2", shape_changed: true },
    { timestamp: "2026-10-18T17:02:00Z", source: "repl_main_thread", model: "claude-opus-5-5", effort: "high", max_tokens: 128000, thinking: "adaptive / summarized", betas: 17, version: "2.1.302", shape_hash: "h1", shape_changed: true },
  ],
  by_source: [{ source: "repl_main_thread", count: 2 }, { source: "compact", count: 1 }],
  shapes: [{ hash: "h1", system_blocks: [30000, 2000], system_chars: 32000, tools: [{ name: "Bash", chars: 9000 }, { name: "Read", chars: 3000 }], tools_chars: 12000 }],
};
const getRequestSystemPrompt = vi.fn(async () => "You are Claude Code");
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getRequestLog: vi.fn(async () => log),
  getRequestSystemPrompt: (...a: unknown[]) => getRequestSystemPrompt(...(a as [])),
}));

import { RequestsView, sourceLabel, estTokens } from "../observability/context-panel/requests";
import { useTabsStore } from "@/stores/tabsStore";

beforeEach(() => {
  useTabsStore.setState({ tabs: [{ tabId: "t1", agentId: "a", label: "a", status: "ready", overrides: {}, session: { session_id: "s1", working_dir: "/mock/a" } }] } as never);
});
afterEach(cleanup);

describe("B209: the Requests view", () => {
  it("names the sources and estimates tokens from characters", () => {
    expect(sourceLabel("repl_main_thread")).toBe("conversation");
    expect(sourceLabel("compact")).toBe("compaction");
    expect(sourceLabel("side_question")).toBe("side question");
    expect(estTokens(32000, 4)).toBe("~8.0k tok");
    expect(estTokens(300, 4)).toBe("~75 tok");
  });

  it("shows the last request, the sizes it carried, the sources and the new shapes", async () => {
    render(<RequestsView sessionId="s1" charsPerToken={4} />);
    const last = await screen.findByTestId("context-requests-last");
    expect(last.textContent).toContain("conversation");
    expect(last.textContent).toContain("claude-opus-5-5 · high");
    expect(last.textContent).toContain("128,000 tok");
    expect(last.textContent).toContain("32,000 chars");
    expect(last.textContent).toContain("~8.0k tok");
    expect(last.textContent).toContain("2 · 12,000 chars");
    expect(screen.getByTestId("context-requests").textContent).toContain("3 requests · conversation 2 · compaction 1");
    expect(screen.getAllByTestId("context-requests-row")).toHaveLength(3);
    expect(screen.getAllByTestId("context-requests-new-shape")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("context-requests-tools"));
    expect(screen.getByTestId("context-requests-toollist").textContent).toContain("Bash");
  });

  it("opens the exact system prompt in the preview", async () => {
    const seen: string[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<{ body: string }>).detail.body);
    window.addEventListener("lc-open-skill-preview", on);
    render(<RequestsView sessionId="s1" charsPerToken={4} />);
    fireEvent.click(await screen.findByTestId("context-requests-prompt"));
    await waitFor(() => expect(seen).toEqual(["You are Claude Code"]));
    window.removeEventListener("lc-open-skill-preview", on);
  });
});
