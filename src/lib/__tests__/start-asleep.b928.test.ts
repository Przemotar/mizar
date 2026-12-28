// @vitest-environment jsdom
// B928 (D0096): a minimized pane quiet for an hour comes back asleep at a start: no process until he
// opens it, its session kept for the next start too.
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<typeof import("@/lib/tauri")>()), spawnSession: spawn }));

import { asleepAtStart } from "@/lib/start-asleep";
import { loadSnapshot, type TabSnapshot } from "@/stores/tabs-snapshot";
import { useTabsStore } from "@/stores/tabsStore";

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const snap = (sessionUuid: string, minimized: boolean): TabSnapshot => ({ agentId: "alpha", label: "alpha", overrides: {}, sessionUuid, workingDir: "/mock/alpha", ...(minimized ? { minimized: true } : {}) });

describe("B928 asleep at the start", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useTabsStore.setState({ tabs: [], activeTabId: null });
  });

  it("only a minimized pane whose last request is an hour old", async () => {
    const lines = vi.fn(async (items: Array<[string, string]>) => items.map(([, uuid]) => ({ uuid, line: null, last_request_ms: uuid === "fresh" ? NOW - H + 1 : uuid === "unknown" ? null : NOW - H })));
    const got = await asleepAtStart([snap("old", true), snap("fresh", true), snap("unknown", true), snap("grid", false)], (s) => s.workingDir, lines, NOW);
    expect([...got]).toEqual([["old", NOW - H]]);
    expect(lines.mock.calls[0]![0].map(([, u]) => u)).toEqual(["old", "fresh", "unknown"]);
    expect((await asleepAtStart([snap("old", true)], (s) => s.workingDir, () => Promise.reject(new Error("no")), NOW)).size).toBe(0);
  });

  it("starts no process, takes no focus, and the next start still knows its session", async () => {
    await useTabsStore.getState().openTab("alpha", "alpha", { resume_uuid: "old", working_dir_override: "/mock/alpha" }, undefined, { asleep: true });
    expect(spawn).not.toHaveBeenCalled();
    expect(useTabsStore.getState()).toMatchObject({ activeTabId: null, tabs: [{ status: "ready", minimized: true, asleep: true, session: null }] });
    expect(loadSnapshot()).toMatchObject([{ sessionUuid: "old", workingDir: "/mock/alpha", minimized: true }]);
  });
});
