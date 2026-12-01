// @vitest-environment jsdom
// I0015 (his word 27.11: all of them; E20, the B629 rules): the notices that are not a pane's own turn
// (the usage limit reset, a worktree note, a failed close) obey Settings > Notifications and Sound,
// the project's quiet rule and the pane's bell, like every other notification.
import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyPaneReady = vi.fn(async () => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  notifyPaneReady: (...a: unknown[]) => notifyPaneReady(...(a as [])),
}));

import { BELL_KEY_PREFIX, notifyNotice } from "@/components/pane/use-pane-attention";
import { DEFAULT_ATTENTION_SETTINGS, saveAttentionSettings } from "@/lib/attention";
import { useQuietRulesStore } from "@/lib/quiet-rules";
import { useInAppNoticeStore } from "@/stores/inAppNoticeStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";

const reset = { event: "turn_done" as const, title: "Usage limit reset", body: "alpha can go on now.", tabId: "t1" };
const toasts = () => notifyPaneReady.mock.calls.length;

beforeEach(() => {
  localStorage.clear();
  notifyPaneReady.mockClear();
  useInAppNoticeStore.setState({ notices: [] });
  useQuietRulesStore.setState({ byProject: {} });
  useTabsStore.setState({ tabs: [{ tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }] as never });
  useWindowFocusStore.setState({ focused: false });
});

describe("I0015 - every notice goes through the attention channel", () => {
  it("Mizar in the background: a desktop toast; in front: a notice in the corner instead", () => {
    notifyNotice(reset);
    expect(notifyPaneReady.mock.calls[0]?.slice(0, 3)).toEqual(["Usage limit reset", "alpha can go on now.", "t1"]);
    useWindowFocusStore.setState({ focused: true });
    notifyNotice(reset);
    expect(toasts()).toBe(1);
    expect(useInAppNoticeStore.getState().notices.at(-1)).toMatchObject({ tabId: "t1", title: "Usage limit reset" });
  });

  it("Settings > Notifications off, or its event unticked: no toast", () => {
    saveAttentionSettings({ ...DEFAULT_ATTENTION_SETTINGS, desktop: false });
    notifyNotice(reset);
    saveAttentionSettings({ ...DEFAULT_ATTENTION_SETTINGS, notifyOn: { ...DEFAULT_ATTENTION_SETTINGS.notifyOn, error: false } });
    notifyNotice({ event: "error", title: "alpha: worktree", body: "The worktree stays", projectId: "alpha" });
    expect(toasts()).toBe(0);
  });

  it("the project's quiet rule and the pane's bell silence it", () => {
    useQuietRulesStore.setState({ byProject: { alpha: { mode: "silent" } } });
    notifyNotice(reset); // the project comes from the pane
    useQuietRulesStore.setState({ byProject: {} });
    localStorage.setItem(BELL_KEY_PREFIX + "t1", "false");
    notifyNotice(reset);
    useWindowFocusStore.setState({ focused: true });
    notifyNotice(reset);
    expect(toasts()).toBe(0);
    expect(useInAppNoticeStore.getState().notices).toHaveLength(0);
  });
});
