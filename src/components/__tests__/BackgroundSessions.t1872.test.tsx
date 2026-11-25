// @vitest-environment jsdom
//
// T1872 (owner s851 09:15): after a restart three sessions ran on in their hosts (59132923,
// f0915d77, e685864b; ~300 MB each) with no pane, no list and no way to end them. The relaunched
// launcher lists every hosted session no pane shows - project, age, memory - with End and Open.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { HostedSession } from "@/lib/tauri";

const list = vi.fn(async (): Promise<HostedSession[]> => []);
const end = vi.fn(async (_id: string) => true);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listBackgroundSessions: () => list(),
  endBackgroundSession: (id: string) => end(id),
}));

import { BackgroundSessions } from "@/components/session/BackgroundSessions";
import { useTabsStore } from "@/stores/tabsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { agentForCwd, formatAge, formatMemory, unadoptedSessions } from "@/lib/background-sessions";

const NOW = Date.now();
const H = 3_600_000;
const hosted = (uuid: string, cwd: string | null, ageMs: number, extra: Partial<HostedSession> = {}): HostedSession => ({
  session_uuid: uuid,
  cwd,
  started_at: NOW - ageMs,
  claude_pid: 100,
  host_pid: 200,
  memory_bytes: 312 * 1024 * 1024,
  exited: false,
  last_activity_ms: null,
  ...extra,
});

const WEBSITE = hosted("e685864b-0467-45a9-8133-e6db1348949a", "C:\\Bare\\website-opus55", 3 * H + 12 * 60_000);
const NOTES = hosted("f0915d77-7c58-4b47-99b0-e9bc74969033", "C:\\Bare\\notes", 2 * H);
const IN_A_PANE = hosted("4dcadefe-1041-40fc-aa05-c76dbfe2f857", "C:\\Work\\agents\\reviewer", H);
const ENDED = hosted("59132923-d0e6-4333-ae1b-4cb1bdd4ed50", "C:\\Work\\agents\\reviewer", H, { exited: true });

beforeEach(() => {
  list.mockResolvedValue([WEBSITE, NOTES, IN_A_PANE, ENDED]);
  end.mockResolvedValue(true);
  useAgentsStore.setState({
    agents: [
      { id: "reviewer", label: "Reviewer", working_dir: "agents/reviewer" } as never,
      { id: "website-opus55", label: "Website", working_dir: "C:\\Bare\\website-opus55" } as never,
    ],
  });
  useTabsStore.setState({
    tabs: [{ tabId: "t1", agentId: "reviewer", session: { session_id: IN_A_PANE.session_uuid } } as never],
    activeTabId: "t1",
  });
});
afterEach(cleanup);

describe("T1872 — Running in background", () => {
  it("lists every hosted session no pane shows, with project, age and memory", async () => {
    render(<BackgroundSessions />);
    const rows = await screen.findAllByTestId("background-session-row");
    // The one in a pane and the ended one are not "running in background".
    expect(rows.map((r) => r.getAttribute("data-session-id"))).toEqual([WEBSITE.session_uuid, NOTES.session_uuid]);
    expect(screen.getByTestId("background-sessions").textContent).toContain("Running in background · 2");
    const web = rows[0]!;
    expect(web.textContent).toContain("Website"); // the project that owns the folder
    expect(web.textContent).toContain("3 h 12 min");
    expect(web.textContent).toContain("312 MB");
    expect(rows[1]!.textContent).toContain("notes"); // no project claims it: the folder's name
  });

  it("End ends the session and the row goes once the host is gone", async () => {
    render(<BackgroundSessions />);
    const rows = await screen.findAllByTestId("background-session-row");
    list.mockResolvedValue([NOTES, IN_A_PANE]);
    fireEvent.click(rows[0]!.querySelector('[data-testid="background-session-end"]')!);
    await waitFor(() => expect(end).toHaveBeenCalledWith(WEBSITE.session_uuid));
    await waitFor(() => expect(screen.getAllByTestId("background-session-row")).toHaveLength(1));
  });

  it("Open re-attaches it into a pane of its project; a folder no project has cannot open", async () => {
    const openTab = vi.fn(async () => {});
    useTabsStore.setState({ openTab } as never);
    render(<BackgroundSessions />);
    const rows = await screen.findAllByTestId("background-session-row");
    const notesOpen = rows[1]!.querySelector('[data-testid="background-session-open"]') as HTMLButtonElement;
    expect(notesOpen.disabled).toBe(true);
    fireEvent.click(rows[0]!.querySelector('[data-testid="background-session-open"]')!);
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith("website-opus55", "Website", {
        resume_uuid: WEBSITE.session_uuid,
        working_dir_override: "C:\\Bare\\website-opus55",
      }),
    );
  });

  it("nothing in the background: no section at all", async () => {
    list.mockResolvedValue([IN_A_PANE]);
    render(<BackgroundSessions />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("background-sessions")).toBeNull();
  });
});

describe("the pure rules", () => {
  it("a repo-relative project folder claims the absolute cwd; the longest match wins", () => {
    const agents = [
      { id: "root", label: "Root", working_dir: "C:/Work" },
      { id: "a2", label: "A2", working_dir: "agents/reviewer" },
    ];
    expect(agentForCwd(agents, "C:\\Work\\agents\\reviewer")?.id).toBe("a2");
    expect(agentForCwd(agents, "C:\\Bare\\x")).toBeNull();
    expect(agentForCwd(agents, null)).toBeNull();
  });
  it("unknown is never zero", () => {
    expect(formatMemory(null)).toBe("memory unknown");
    expect(formatAge(0, NOW)).toBe("age unknown");
    expect(formatMemory(1.5 * 1024 * 1024 * 1024)).toBe("1.5 GB");
  });
  it("oldest first, ended and pane-bound ones out", () => {
    const out = unadoptedSessions([WEBSITE, NOTES, IN_A_PANE, ENDED], new Set([IN_A_PANE.session_uuid]));
    expect(out.map((h) => h.session_uuid)).toEqual([WEBSITE.session_uuid, NOTES.session_uuid]);
  });

  // B552 (report 2026-11-19-1614): a pane closed with X is gone at once while `claude stop` runs for
  // seconds; the session it is ending is no row meanwhile, and a session listed twice is one row.
  it("B552: a session a close is ending is not running in background; one row per session", () => {
    const out = unadoptedSessions([WEBSITE, NOTES, { ...NOTES, host_pid: 0 }], new Set(), new Set([WEBSITE.session_uuid]));
    expect(out.map((h) => h.session_uuid)).toEqual([NOTES.session_uuid]);
  });
});
