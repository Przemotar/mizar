// @vitest-environment jsdom
//
// T1883 visual audit round 2 (s852) — the screens round 1 never reached, one test per fixed
// finding (results/2026-09-24-launcher-visual-audit-r2-s852/FINDINGS.md). Each asserts the element
// the finding is about is PRESENT in its new shape (or absent), never just "renders".

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const NOTES_LIKE =
  "! Connected · tools fetch failed — Invalid result for tools/list: missing required resultType — servers implementing protocol revision 2026-07-28 MUST include it (the absent-means-complete bridge applies only to earlier-revision servers)";

const mcpCalls: unknown[] = [];
const hostStatus = vi.fn(async () => ({ detached: true }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === "pty_host_status" ? hostStatus() : [])),
  Channel: class {},
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ccMcpServers: async (dir: unknown) => {
    mcpCalls.push(dir);
    return {
      servers: [
        { name: "claude.ai Docs", url: "https://api.example.com/v1/pages/mcp", status: "✔ Connected" },
        { name: "claude.ai Notes", url: "https://notes-bot.example-worker-host.workers.dev/v1/deep/path/to/the/mcp", status: NOTES_LIKE },
      ],
      error: null,
    };
  },
  ccConfig: async () => ({
    entries: [
      { key: "model", value: "claude-opus-5-5", source: "C:/u/.claude/settings.json", effective: true },
      { key: "effortLevel", value: "medium", source: "C:/u/.claude/settings.json", effective: true },
      { key: "effortLevel", value: "high", source: "C:/u/.claude/settings.local.json", effective: false },
    ],
    sources_read: ["C:/u/.claude/settings.json"],
  }),
  listResumableSessions: async () => [
    { uuid: "96d27f60-e085-4552-a4eb-979121a65edd", mtime: Math.floor(Date.now() / 1000) - 7200, preview: "Fix the booster screen", ai_title: "Sounds and music", cwd: null },
    { uuid: "288288e0-fb9e-4f58-9df0-5d9aba8450e4", mtime: Math.floor(Date.now() / 1000) - 86400 * 3, preview: "", ai_title: null, cwd: null },
  ],
  resumeSessionStats: async () => [
    { uuid: "96d27f60-e085-4552-a4eb-979121a65edd", turns: 14, model: "claude-opus-5-5", last_message: "Fixed: the list now scrolls.", size_bytes: 1_300_000 },
  ],
  readResumeTranscript: async () => [],
  readResumeTranscriptTail: async () => ({ messages: [], capped: false }),
}));

import { CcInspector } from "../diagnostics/CcInspector";
import { ResumeModal } from "../session/ResumeModal";
import { RebuildPanel } from "../top-bar/RebuildPanel";
import { AppBar } from "../top-bar/AppBar";
import { useAgentsStore } from "@/stores/agentsStore";
import { mcpStatusParts, middleTruncate, withSourceRuns } from "@/lib/cc-inspector-view";
import { resumeAge, resumeMatches, resumeMetaLine, resumeRowTitle } from "@/lib/resume-rows";

afterEach(cleanup);
beforeEach(() => {
  mcpCalls.length = 0;
});

describe("C1-C3 / C5-C9: the Claude Code configuration dialog", () => {
  it("has the one dialog head (title + close) and the app's segmented tabs", async () => {
    render(<CcInspector tab="config" sessionId={null} workingDir="C:/p" onClose={() => {}} />);
    expect(screen.getByTestId("dialog-header").textContent).toContain("Claude Code configuration");
    expect(screen.getByRole("button", { name: "Close the configuration" })).toBeTruthy();
    expect(screen.getByTestId("cc-inspector-tab-mcp").closest(".lc-seg")).not.toBeNull();
    expect(screen.getByTestId("cc-inspector-tab-config").getAttribute("aria-pressed")).toBe("true");
    // C5: one height for every tab.
    expect(screen.getByTestId("cc-inspector").style.height).toBe("720px");
    expect(screen.getByTestId("cc-inspector").style.maxHeight).toBe("80vh");
  });

  it("MCP servers: two-line rows, a status chip, the URL cut in the middle, CC's detail labelled - no table", async () => {
    render(<CcInspector tab="mcp" sessionId={null} workingDir="C:/p" onClose={() => {}} />);
    const rows = await screen.findAllByTestId("mcp-server-row");
    expect(rows).toHaveLength(2);
    expect(document.querySelector("[data-testid='cc-inspector'] table")).toBeNull();
    const chips = screen.getAllByTestId("mcp-status").map((c) => c.textContent);
    expect(chips).toEqual(["Connected", "Connected · warning"]);
    expect(screen.getByTestId("mcp-detail").textContent).toMatch(/^claude mcp list: tools fetch failed/);
    const url = screen.getAllByTestId("mcp-url")[1]!;
    expect(url.textContent).toContain("…");
    expect(url.getAttribute("title")).toBe("https://notes-bot.example-worker-host.workers.dev/v1/deep/path/to/the/mcp");
    // C4: asked in the pane's folder.
    expect(mcpCalls).toEqual(["C:/p"]);
  });

  it("Config: the settings file heads its run of rows once; a shadowed row is muted by colour, not opacity", async () => {
    render(<CcInspector tab="config" sessionId={null} workingDir="C:/p" onClose={() => {}} />);
    await screen.findAllByTestId("config-row");
    expect(screen.getAllByTestId("config-source-head").map((h) => h.textContent)).toEqual([
      "C:/u/.claude/settings.json",
      "C:/u/.claude/settings.local.json",
    ]);
    const shadowed = screen.getAllByTestId("config-row").find((r) => r.getAttribute("data-effective") === "false")!;
    expect(shadowed.style.opacity).toBe("");
  });

  it("the pure rules", () => {
    expect(mcpStatusParts("✔ Connected")).toEqual({ state: "connected", label: "Connected", detail: null });
    expect(mcpStatusParts("✗ Failed to connect").state).toBe("failed");
    const w = mcpStatusParts(NOTES_LIKE);
    expect(w.state).toBe("warning");
    expect(w.detail).toMatch(/^tools fetch failed/);
    expect(middleTruncate("abcdefghij", 5)).toBe("abc…j");
    expect(middleTruncate("short", 10)).toBe("short");
    expect(withSourceRuns([{ source: "a" }, { source: "a" }, { source: "b" }]).map((r) => r.startsRun)).toEqual([true, false, true]);
  });
});

describe("R1-R4 (T1879): the Resume dialog", () => {
  beforeEach(() => {
    useAgentsStore.setState({ agents: [{ id: "beta", label: "Beta", working_dir: "C:/games/beta" }] as never });
  });

  it("titles rows by the AI title, says so for an empty session, and shows age · turns · model · size and the last message", async () => {
    render(<ResumeModal agentId="beta" triggerTabId="t" onClose={() => {}} />);
    const titles = await screen.findAllByTestId("resume-modal-title");
    expect(titles.map((t) => t.textContent)).toEqual(["Sounds and music", "Empty session: no messages"]);
    await waitFor(() => expect(screen.getAllByTestId("resume-modal-meta")[0]!.textContent).toBe("2 h ago · 14 turns · Opus 5.5 · 1.2 MB"));
    expect(screen.getByTestId("resume-modal-last").textContent).toBe("Fixed: the list now scrolls.");
    // the id is not on the row face any more (tooltip / Copy only)
    expect(titles[0]!.closest("[data-testid='resume-modal-row']")!.textContent).not.toContain("96d27f60");
    expect(screen.getAllByRole("button", { name: "Preview" })).toHaveLength(2);
    expect(screen.getByTestId("dialog-header").textContent).toContain("Resume a previous session");
  });

  it("the search box filters rows", async () => {
    render(<ResumeModal agentId="beta" triggerTabId="t" onClose={() => {}} />);
    await screen.findAllByTestId("resume-modal-row");
    fireEvent.change(screen.getByTestId("resume-search"), { target: { value: "scrolls" } });
    await waitFor(() => expect(screen.getAllByTestId("resume-modal-row")).toHaveLength(1));
  });

  it("Esc in the preview closes the preview, not the Resume dialog under it", async () => {
    const onClose = vi.fn();
    render(<ResumeModal agentId="beta" triggerTabId="t" onClose={onClose} />);
    fireEvent.click((await screen.findAllByTestId("resume-modal-preview"))[0]!);
    await screen.findByTestId("resume-viewer");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("resume-viewer")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("resume-modal")).toBeTruthy();
  });

  it("the pure rules", () => {
    expect(resumeRowTitle({ ai_title: null, preview: "" })).toBeNull();
    expect(resumeRowTitle({ ai_title: " ", preview: "Hi" })).toBe("Hi");
    const now = Date.UTC(2026, 8, 24, 12);
    expect(resumeAge(now / 1000 - 90, now)).toBe("1 min ago");
    expect(resumeMetaLine({ mtime: now / 1000 - 3 * 86400 }, undefined, now)).toBe("3 d ago");
    expect(resumeMatches({ uuid: "abc", ai_title: "Sound work", preview: "" }, undefined, "sound")).toBe(true);
    expect(resumeMatches({ uuid: "abc", ai_title: "Sound work", preview: "" }, undefined, "music")).toBe(false);
  });
});

describe("U1 / U2: the Update panel", () => {
  it("closes with an icon button that has a name, and does not claim the restart ends sessions under the host", async () => {
    render(<RebuildPanel commitsBehind={2} recent={["abc fix"]} onClose={() => {}} isWindows />);
    expect(screen.getByRole("button", { name: "Close the update panel" }).textContent).toBe("");
    await waitFor(() => expect(screen.getByTestId("rebuild-note").textContent).toContain("keep running in their session host"));
    expect(screen.getByTestId("rebuild-note").textContent).not.toContain("ends open sessions");
  });
});

describe("W1 / S1 / C10", () => {
  it("S1: Settings is the gear, not the sliders Display also uses", () => {
    render(<AppBar onOpenSettings={() => {}} />);
    const svg = screen.getByTestId("app-bar-settings").querySelector("svg")!;
    expect(svg.getAttribute("class")).toContain("lucide-settings");
    expect(svg.getAttribute("class")).not.toContain("settings-2");
  });

  it("C10: the scrollbar corner is transparent (no white square in the dark theme)", () => {
    const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
    expect(css).toMatch(/::-webkit-scrollbar-corner\s*\{\s*background:\s*transparent;/);
  });
});
