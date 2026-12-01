// @vitest-environment jsdom
// B761 (the 0.2 code review): a pane looked at while it was still starting (no session id yet) kept
// that time under its tab id, and read it under the session id once that came - so its first reply
// showed as unseen although he was looking at it.
import { describe, expect, it } from "vitest";
import { bindSeenToTabs, noteSeen, seenAt } from "@/stores/paneSignalStore";
import type { Tab } from "@/stores/tabsStore";

describe("B761: a new pane's seen time survives its session id arriving", () => {
  it("the time noted under the tab id moves to the session", () => {
    let tabs = [{ tabId: "tab-b761", session: null, overrides: {} }] as unknown as Tab[];
    bindSeenToTabs(() => tabs);
    noteSeen("tab-b761", 5_000);
    expect(seenAt("tab-b761")).toBe(5_000);
    tabs = [{ tabId: "tab-b761", session: { session_id: "uuid-b761" }, overrides: {} }] as unknown as Tab[];
    expect(seenAt("tab-b761")).toBe(5_000);
    expect(seenAt("uuid-b761")).toBe(5_000);
  });
});
