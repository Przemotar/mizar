// @vitest-environment jsdom
//
// B337 (Mac scenarios round 2, S3): a session resumed from the sidebar's Recent list showed "new
// session" in its pane header and had no title in its Open sessions row, although its transcript
// holds `ai-title` records and the Recent row showed the title. A live pane takes its title from the
// `ai-title` records the transcript tailer forwards, and a resumed pane tails from the file's END
// (T1368 F1: the history is the replay's), so the records already there never reach it.
// B343: the title now comes with the resume state (`read_resume_state`'s `ai_title`, which prefers
// a `/rename`) instead of a project-wide `list_resumable_sessions` scan per resumed pane.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const listResumableSessions = vi.fn();
const readResumeState = vi.fn();
const spawnSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  listResumableSessions: (...a: unknown[]) => listResumableSessions(...a),
  readResumeState: (...a: unknown[]) => readResumeState(...a),
  readResumeTranscript: async () => [],
  backfillObservabilityFromTranscript: async () => 0,
  spawnSession: (...a: unknown[]) => spawnSession(...a),
  closeSession: vi.fn(),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { seedResumeTitle } from "../resume-title";
import { useResumeHistory } from "../use-resume-history";

const UUID = "b337-0001-4c1d-9e0a-aaaaaaaaaaaa";
const tab = (over: Partial<Tab> = {}): Tab => ({
  tabId: "tab-b337",
  agentId: "alpha",
  label: "alpha",
  session: null,
  status: "ready",
  overrides: { resume_uuid: UUID },
  ...over,
});
const title = () => useTabsStore.getState().tabs.find((t) => t.tabId === "tab-b337")?.sessionTitle;
const resumeState = (ai_title: string | null) => ({
  last_turn_closed: true,
  last_entry_ts_ms: null,
  agent_reports: [],
  finished_tool_use_ids: [],
  agents: [],
  ai_title,
});

function renderHistory(t: Tab, resumeUuid: string | undefined) {
  return renderHook(() =>
    useResumeHistory({
      tab: t,
      resumeUuid,
      transcriptDir: "projects/alpha",
      messages: [],
      setMessages: () => {},
      appendSystemMsg: () => {},
      setResumeScrollKey: () => {}, away: false,
    }),
  );
}

beforeEach(() => {
  listResumableSessions.mockReset().mockResolvedValue([]);
  readResumeState.mockReset().mockResolvedValue(resumeState("Release audit and the test pass"));
  spawnSession.mockReset().mockResolvedValue({ session_id: UUID, agent_id: "alpha", working_dir: "/mock/alpha", spawned_at: "" });
});

describe("B337 a resumed pane takes the title its transcript already has", () => {
  it("seeds the title from the resume state, with no listing scan (B343)", async () => {
    useTabsStore.setState({ tabs: [tab()] } as never);
    renderHistory(tab(), UUID);
    await waitFor(() => expect(title()).toBe("Release audit and the test pass"));
    expect(readResumeState).toHaveBeenCalledWith("projects/alpha", UUID);
    expect(listResumableSessions).not.toHaveBeenCalled();
    expect(useTabsStore.getState().tabs[0]!.titleIsUserSet).toBeFalsy();
  });

  it("never replaces a rename or a title a live ai-title already gave", () => {
    useTabsStore.setState({ tabs: [tab({ sessionTitle: "My name", titleIsUserSet: true })] } as never);
    seedResumeTitle("tab-b337", "Release audit and the test pass");
    expect(title()).toBe("My name");

    useTabsStore.setState({ tabs: [tab({ sessionTitle: "Newer live title" })] } as never);
    seedResumeTitle("tab-b337", "Release audit and the test pass");
    expect(title()).toBe("Newer live title");
  });

  it("a session Claude Code never titled keeps the pane's default", async () => {
    readResumeState.mockResolvedValue(resumeState(null));
    useTabsStore.setState({ tabs: [tab()] } as never);
    renderHistory(tab(), UUID);
    await waitFor(() => expect(readResumeState).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(title()).toBeUndefined();
  });

  it("a new session asks nothing", () => {
    useTabsStore.setState({ tabs: [tab()] } as never);
    renderHistory(tab(), undefined);
    expect(readResumeState).not.toHaveBeenCalled();
    expect(listResumableSessions).not.toHaveBeenCalled();
  });

  it("a resume opened from a row that knows the title shows it from the first frame", async () => {
    useTabsStore.setState({ tabs: [], activeTabId: null, tabsLimit: 6 } as never);
    const p = useTabsStore.getState().openTab("alpha", "alpha", { resume_uuid: UUID }, undefined, {
      title: "Release audit and the test pass",
    });
    // the placeholder, before the spawn resolves
    expect(useTabsStore.getState().tabs[0]!.sessionTitle).toBe("Release audit and the test pass");
    await p;
    const t = useTabsStore.getState().tabs[0]!;
    expect(t.sessionTitle).toBe("Release audit and the test pass");
    expect(t.titleIsUserSet).toBeFalsy();
  });
});
