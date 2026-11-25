// @vitest-environment jsdom
//
// T1823 (s849) — on Windows the liveness probe could not look (no `ps`), answered `live: false`,
// and the resume started a second `claude` on a session that was running in another window.
// UNKNOWN is never "free"; a session this launcher already runs is focused, not resumed again.
//
// FAILS BEFORE: ResumeList resumed on an `unknown` verdict and on a probe that threw; ResumeModal
// never probed at all.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const UUID = "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e";
const openTab = vi.fn(async () => {});
const closeTab = vi.fn(async () => {});
const setActive = vi.fn();
const probe = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listResumableSessions: async () => [
    { uuid: UUID, mtime: Math.floor(Date.now() / 1000) - 600, preview: "orchestrator", ai_title: "Run s849", cwd: "/repo" },
  ],
  listActiveSessions: async () => [],
  probeSessionLiveness: (...a: unknown[]) => probe(...a),
}));

import { ResumeList } from "../session/ResumeList";
import { ResumeModal } from "../session/ResumeModal";
import { ConfirmHost } from "../modals/ConfirmHost";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useConfirmStore } from "@/stores/confirmStore";
import { resumeGate } from "@/lib/resume-gate";

const UNKNOWN = {
  live: false,
  kind: "unknown" as const,
  detail: "Could not check whether this session is running elsewhere (no listing). If it is, resuming it writes to the same transcript.",
  pid: null,
  tmux_socket: null,
  tmux_session: null,
};
const FREE = { ...UNKNOWN, kind: "none" as const, detail: "No process on this machine holds this session id." };

function stores(tabs: unknown[] = []) {
  useAgentsStore.setState({ agents: [{ id: "worker", label: "worker", working_dir: "/repo" }] as never });
  useTabsStore.setState({ openTab, closeTab, setActive, tabs } as never);
  useConfirmStore.setState({ pending: null });
}

beforeEach(() => {
  openTab.mockClear();
  closeTab.mockClear();
  setActive.mockClear();
  probe.mockReset();
});
afterEach(cleanup);

describe("resumeGate (pure)", () => {
  it("unknown asks, none resumes, an own tab is focused", () => {
    expect(resumeGate(UNKNOWN, null).action).toBe("ask");
    expect(resumeGate(FREE, null).action).toBe("resume");
    expect(resumeGate(FREE, "t1")).toEqual({ action: "focus", tabId: "t1" });
  });

  it("T1819 H4: a live session host resumes (the spawn attaches), an own tab still wins", () => {
    const HOST = { ...UNKNOWN, live: true, kind: "host" as const, pid: 4242 };
    expect(resumeGate(HOST, null).action).toBe("resume");
    expect(resumeGate(HOST, "t1")).toEqual({ action: "focus", tabId: "t1" });
  });
});

describe("ResumeList — an UNKNOWN verdict is not a free session", () => {
  it("unknown -> the popup names the risk, nothing is spawned", async () => {
    probe.mockResolvedValue(UNKNOWN);
    stores();
    render(<ResumeList />);
    fireEvent.click(await screen.findByTestId("resume-row"));
    const dialog = await screen.findByTestId("resume-takeover-dialog");
    expect(dialog.textContent).toContain("may be running elsewhere");
    expect(dialog.textContent).toContain("same transcript");
    expect(openTab).not.toHaveBeenCalled();
  });

  it("a probe that throws asks too — it could not look", async () => {
    probe.mockRejectedValue(new Error("probe_session_liveness not found"));
    stores();
    render(<ResumeList />);
    fireEvent.click(await screen.findByTestId("resume-row"));
    await screen.findByTestId("resume-takeover-dialog");
    expect(openTab).not.toHaveBeenCalled();
  });
});

describe("ResumeModal (/resume) — the same gate", () => {
  it("unknown -> an in-app confirm first; Cancel spawns nothing and keeps the pane", async () => {
    probe.mockResolvedValue(UNKNOWN);
    stores();
    render(
      <>
        <ResumeModal agentId="worker" triggerTabId="t0" onClose={() => {}} />
        <ConfirmHost />
      </>,
    );
    fireEvent.click(await screen.findByTitle("Resume this session in a new pane (--resume)"));
    await waitFor(() => expect(useConfirmStore.getState().pending?.message).toContain("same transcript"));
    useConfirmStore.getState().settle(false);
    await waitFor(() => expect(useConfirmStore.getState().pending).toBeNull());
    expect(openTab).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
  });

  it("unknown -> `Resume anyway` is his informed click, and only then the resume runs", async () => {
    probe.mockResolvedValue(UNKNOWN);
    stores();
    render(<ResumeModal agentId="worker" triggerTabId="t0" onClose={() => {}} />);
    fireEvent.click(await screen.findByTitle("Resume this session in a new pane (--resume)"));
    await waitFor(() => expect(useConfirmStore.getState().pending).not.toBeNull());
    useConfirmStore.getState().settleChoice("resume");
    await waitFor(() => expect(openTab).toHaveBeenCalled());
  });

  it("a session this launcher already runs is FOCUSED, never resumed a second time", async () => {
    probe.mockResolvedValue({ ...UNKNOWN, live: true, kind: "process" as const });
    stores([{ tabId: "t-own", kind: "session", session: { session_id: UUID } }]);
    render(<ResumeModal agentId="worker" triggerTabId="t0" onClose={() => {}} />);
    fireEvent.click(await screen.findByTitle("Resume this session in a new pane (--resume)"));
    await waitFor(() => expect(setActive).toHaveBeenCalledWith("t-own"));
    expect(openTab).not.toHaveBeenCalled();
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("T1819 H4: a live session host -> the resume ATTACHES to it, no takeover confirm", async () => {
    probe.mockResolvedValue({ ...UNKNOWN, live: true, kind: "host" as const, pid: 4242 });
    stores();
    render(<ResumeModal agentId="worker" triggerTabId="t0" onClose={() => {}} />);
    fireEvent.click(await screen.findByTitle("Resume this session in a new pane (--resume)"));
    await waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("nothing holds it -> the resume proceeds as before, no confirm", async () => {
    probe.mockResolvedValue(FREE);
    stores();
    render(<ResumeModal agentId="worker" triggerTabId="t0" onClose={() => {}} />);
    fireEvent.click(await screen.findByTitle("Resume this session in a new pane (--resume)"));
    await waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(useConfirmStore.getState().pending).toBeNull();
  });
});
