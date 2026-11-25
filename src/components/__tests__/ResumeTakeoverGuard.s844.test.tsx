// @vitest-environment jsdom
//
// L12 point 3 / G9c (owner, s843 20:07 + ruling 20:09) — he clicked "resume" on a row the sidebar
// had marked `busy elsewhere`. The session was genuinely live (the successor, in a private tmux on
// its own socket) and the launcher started a SECOND claude on the same transcript: two writers, one
// jsonl, the tmux one killed by hand.
//
// The guard could not have stopped it, and that is the measurement this batch rests on: the
// occupancy guard runs only when the target cwd is a LINKED WORKTREE (`guard_decision`, owner ruling
// s702 — the main checkout may hold as many sessions as he likes), and that session's cwd was the
// main checkout.
//
// FAILS BEFORE: `handleResume` called `openTab` directly — no probe, no popup, no way to attach.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { SessionLiveness } from "@/lib/tauri";

const openTab = vi.fn(async () => {});
const probe = vi.fn<(uuid: string) => Promise<SessionLiveness>>();
const attach = vi.fn(async (_socket: string, _session: string) => "tmux -L claude-successor attach-session -t succ-1");

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listResumableSessions: async () => [
    {
      uuid: "69e31a75-c390-45db-a0d9-13d810878ef0",
      mtime: Math.floor(Date.now() / 1000) - 30,
      preview: "successor session",
      ai_title: "Successor run s843",
      cwd: "/repo",
    },
  ],
  probeSessionLiveness: (uuid: string) => probe(uuid),
  attachTmuxSession: (socket: string, session: string) => attach(socket, session),
}));

import { ResumeList } from "../session/ResumeList";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";

const LIVE_TMUX = {
  live: true,
  kind: "tmux" as const,
  detail: "A tmux session (succ-1) on socket `claude-successor` is running this session id (pid 574).",
  pid: 574,
  tmux_socket: "claude-successor",
  tmux_session: "succ-1",
};

async function resumeList() {
  useAgentsStore.setState({ agents: [{ id: "worker", label: "worker", working_dir: "/repo" }] as never });
  useTabsStore.setState({ openTab } as never);
  const r = render(<ResumeList />);
  await screen.findByTestId("resume-row");
  return r;
}

// B422 (flaked once under load): the card is in the DOM a moment before its mount effect takes
// focus - React runs passive effects in a task of their own, and under CPU starvation the test's
// continuation won that race, focused the textarea first and then lost it to the card's one-time
// focus. The card taking focus is part of the setup; wait for it, then test that nothing steals it.
async function cardHasTakenFocus(card: HTMLElement) {
  await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
}

beforeEach(() => {
  openTab.mockClear();
  attach.mockClear();
  probe.mockReset();
});
afterEach(cleanup);

describe("resuming a session that is live somewhere else", () => {
  it("THE INCIDENT: a live tmux session is never taken over silently - the popup comes first", async () => {
    probe.mockResolvedValue(LIVE_TMUX);
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    const dialog = await screen.findByTestId("resume-takeover-dialog");
    expect(dialog.textContent).toContain("This session is active elsewhere");
    expect(dialog.textContent).toContain("its workers stop");
    expect(dialog.textContent).toContain("claude-successor");
    expect(openTab).not.toHaveBeenCalled();
  });

  it("ATTACH is offered for a tmux holder and starts no second process", async () => {
    probe.mockResolvedValue(LIVE_TMUX);
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await screen.findByTestId("resume-takeover-dialog");
    fireEvent.click(screen.getByText("Attach"));
    await waitFor(() => expect(attach).toHaveBeenCalledWith("claude-successor", "succ-1"));
    expect(openTab).not.toHaveBeenCalled();
  });

  it("Cancel leaves the live session alone", async () => {
    probe.mockResolvedValue(LIVE_TMUX);
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await screen.findByTestId("resume-takeover-dialog");
    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.queryByTestId("resume-takeover-dialog")).toBeNull());
    expect(openTab).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it("`Resume anyway` is his informed click - and only then does the takeover happen", async () => {
    probe.mockResolvedValue(LIVE_TMUX);
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await screen.findByTestId("resume-takeover-dialog");
    fireEvent.click(screen.getByText("Resume anyway"));
    await waitFor(() => expect(openTab).toHaveBeenCalled());
  });

  it("a live process that is NOT in tmux gets the popup without an Attach button", async () => {
    probe.mockResolvedValue({
      live: true,
      kind: "process",
      detail: "A live `claude` process (pid 15687) carries this session id.",
      pid: 15687,
      tmux_socket: null,
      tmux_session: null,
    });
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await screen.findByTestId("resume-takeover-dialog");
    expect(screen.queryByText("Attach")).toBeNull();
    expect(screen.getByText("Resume anyway")).toBeTruthy();
  });

  it("nothing holds the session -> the resume proceeds exactly as before, no popup", async () => {
    probe.mockResolvedValue({
      live: false,
      kind: "none",
      detail: "No process on this machine holds this session id.",
      pid: null,
      tmux_socket: null,
      tmux_session: null,
    });
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(screen.queryByTestId("resume-takeover-dialog")).toBeNull();
  });

  // T1823 (s849) reverses this case: "could not look" resumed silently, and on Windows (no `ps`)
  // that started a second `claude` on a live session. It still never BLOCKS him — it asks, and
  // `Resume anyway` goes through.
  it("a probe that cannot run asks instead of resuming silently - and never blocks him", async () => {
    probe.mockRejectedValue(new Error("ps unavailable"));
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await screen.findByTestId("resume-takeover-dialog");
    expect(openTab).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Resume anyway"));
    await waitFor(() => expect(openTab).toHaveBeenCalled());
  });
});

// R11 (review 2026-09-29): the card's effect re-ran on every list re-render (an inline onCancel,
// a 30 s tick), re-focused its button and re-registered a window-wide capture Esc.
describe("R11 - the takeover card neither steals focus nor Esc", () => {
  it("a re-render keeps the caret where the user is typing, and Esc elsewhere does not cancel", async () => {
    probe.mockResolvedValue(LIVE_TMUX);
    const { rerender } = await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    await cardHasTakenFocus(await screen.findByTestId("resume-takeover-dialog"));
    const outside = document.createElement("textarea");
    document.body.appendChild(outside);
    outside.focus();
    rerender(<ResumeList />);
    useAgentsStore.setState({ agents: [{ id: "worker", label: "worker", working_dir: "/repo" }] as never });
    expect(document.activeElement).toBe(outside);
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(screen.getByTestId("resume-takeover-dialog")).toBeTruthy();
    // Esc on the card itself still cancels
    fireEvent.keyDown(screen.getByTestId("resume-takeover-dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("resume-takeover-dialog")).toBeNull());
    outside.remove();
  });
});

// B354: the card lived inside the list, which returns nothing while it reloads or holds no row, so
// an agents change unmounted the card - and mounting it anew took the caret out of his typing (the
// R11 case above flaked under load on exactly that).
describe("B354 - the takeover card outlives a list reload", () => {
  it("stays mounted, keeps his caret and still answers Esc when the list empties under it", async () => {
    probe.mockResolvedValue(LIVE_TMUX);
    await resumeList();
    fireEvent.click(screen.getByTestId("resume-row"));
    const card = await screen.findByTestId("resume-takeover-dialog");
    await cardHasTakenFocus(card);
    const outside = document.createElement("textarea");
    document.body.appendChild(outside);
    outside.focus();
    useAgentsStore.setState({ agents: [] as never });
    await waitFor(() => expect(screen.queryByTestId("resume-row")).toBeNull());
    expect(screen.getByTestId("resume-takeover-dialog")).toBe(card);
    expect(document.activeElement).toBe(outside);
    fireEvent.keyDown(card, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("resume-takeover-dialog")).toBeNull());
    outside.remove();
  });
});
