// @vitest-environment jsdom
//
// B158: the pane panel's state - it opens on the latest artifact, the placement is remembered per
// session, a file link opens the Files tab of THAT pane, and a new artifact only grows the count.

import { describe, it, expect, beforeEach, vi } from "vitest";

const payload = { current: { records: [] as unknown[], plan: null as string | null, plan_at: null as string | null } };
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => payload.current) }));

import { useArtifactsStore, placementKey } from "@/stores/artifactsStore";

const rec = (id: string, url: string, title: string, min: number) => [
  { kind: "use", tool_use_id: id, timestamp: new Date(Date.UTC(2026, 9, 13, 10, min)).toISOString(), input: { file_path: `/p/${id}.html` } },
  { kind: "result", tool_use_id: id, timestamp: new Date(Date.UTC(2026, 9, 13, 10, min)).toISOString(), result: { url, path: `/p/${id}.html`, title } },
];

beforeEach(() => {
  window.localStorage.clear();
  useArtifactsStore.setState({ bySession: {}, panelByTab: {}, placementBySession: {} });
  payload.current = { records: [], plan: null, plan_at: null };
});

describe("B158 artifacts store", () => {
  it("loads, and a new artifact grows the count without opening anything", async () => {
    payload.current.records = rec("a", "https://claude.ai/artifact/aaa", "A", 1);
    await useArtifactsStore.getState().load("s1", "/w");
    expect(useArtifactsStore.getState().bySession.s1?.entries).toHaveLength(1);
    payload.current.records = [...rec("a", "https://claude.ai/artifact/aaa", "A", 1), ...rec("b", "https://claude.ai/artifact/bbb", "B", 5)];
    await useArtifactsStore.getState().load("s1", "/w");
    expect(useArtifactsStore.getState().bySession.s1?.entries).toHaveLength(2);
    expect(useArtifactsStore.getState().panelByTab.t1?.open ?? false).toBe(false);
  });

  it("opens on the latest artifact", async () => {
    payload.current.records = [...rec("a", "https://claude.ai/artifact/aaa", "A", 1), ...rec("b", "https://claude.ai/artifact/bbb", "B", 5)];
    await useArtifactsStore.getState().load("s1", "/w");
    useArtifactsStore.getState().openPanel("t1", "s1", "artifacts");
    expect(useArtifactsStore.getState().panelByTab.t1).toMatchObject({ open: true, tab: "artifacts", selectedUrl: "https://claude.ai/artifact/bbb" });
  });

  it("the placement is remembered per session", () => {
    useArtifactsStore.getState().setPlacement(placementKey("t1", "s1"), "below");
    expect(JSON.parse(window.localStorage.getItem("cl-artifact-panel-placement-v1")!)).toEqual({ s1: "below" });
    expect(placementKey("t9", null)).toBe("tab:t9");
  });

  it("a file link opens THIS pane's Files tab; Esc-style unfill and close", () => {
    useArtifactsStore.getState().previewFile("t2", { path: "src/a.ts", agentId: "alpha", cwd: "/w" });
    expect(useArtifactsStore.getState().panelByTab.t2).toMatchObject({ open: true, tab: "files", selectedFile: "src/a.ts" });
    expect(useArtifactsStore.getState().panelByTab.t1).toBeUndefined();
    useArtifactsStore.getState().setFilled("t2", true);
    useArtifactsStore.getState().closePanel("t2");
    expect(useArtifactsStore.getState().panelByTab.t2).toMatchObject({ open: false, filled: false });
  });
});
