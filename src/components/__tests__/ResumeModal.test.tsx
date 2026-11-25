// @vitest-environment jsdom
//
// Covers ResumeModal's lifecycle wiring: it loads resumable sessions for the agent's
// working dir on mount, and closes on Escape / backdrop click. The session-row body is
// left to ResumeViewer; here we verify the load-wiring + dismissal. tauri mocked.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

const { listSpy } = vi.hoisted(() => ({ listSpy: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", () => ({ listResumableSessions: listSpy }));

import { ResumeModal } from "../session/ResumeModal";
import { useAgentsStore } from "@/stores/agentsStore";

afterEach(() => {
  cleanup();
  listSpy.mockClear();
});

function seedAgent() {
  useAgentsStore.setState({
    agents: [{ id: "alpha", working_dir: "/repo/alpha" } as never],
    loading: false,
    error: null,
  });
}

describe("ResumeModal (lifecycle wiring — T630 coverage)", () => {
  it("loads resumable sessions for the agent's working dir on mount", () => {
    seedAgent();
    render(<ResumeModal agentId="alpha" triggerTabId="t1" onClose={vi.fn()} />);
    expect(listSpy).toHaveBeenCalledWith("/repo/alpha");
  });

  it("closes on Escape", () => {
    seedAgent();
    const onClose = vi.fn();
    render(<ResumeModal agentId="alpha" triggerTabId="t1" onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on a backdrop click", () => {
    seedAgent();
    const onClose = vi.fn();
    render(<ResumeModal agentId="alpha" triggerTabId="t1" onClose={onClose} />);
    // Visual audit r2 (s852): the shared Dialog shell, portalled to <body>; its scrim is the backdrop.
    fireEvent.click(document.querySelector(".lc-scrim") as Element);
    expect(onClose).toHaveBeenCalled();
  });
});
