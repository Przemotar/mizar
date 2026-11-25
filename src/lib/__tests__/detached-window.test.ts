// T1793 (s847) — the one opener behind `subagent-window.ts` and `ptydebug-window.ts`.
//
// Before this, the label rule, the URL rule and open-or-focus existed twice; these cases cover
// them ONCE, and then check that both bindings still produce exactly what they produced before.

import { describe, it, expect, beforeEach, vi } from "vitest";

const setFocus = vi.fn();
const created: Array<{ label: string; opts: Record<string, unknown> }> = [];
let existing: unknown = null;

vi.mock("@tauri-apps/api/webviewWindow", () => {
  class FakeWebviewWindow {
    constructor(label: string, opts: Record<string, unknown>) {
      created.push({ label, opts });
    }
    static getByLabel = async () => existing;
    once(event: string, cb: () => void) {
      if (event === "tauri://created") setTimeout(cb, 0);
      return Promise.resolve(() => {});
    }
  }
  return { WebviewWindow: FakeWebviewWindow };
});

import {
  DETACHED_PREFIX,
  detachedWindowLabel,
  detachedWindowUrl,
  openDetachedWindow,
} from "@/lib/detached-window";
import { subagentWindowLabel, subagentWindowUrl, openSubagentWindow } from "@/lib/subagent-window";
import { ptyDebugWindowLabel, ptyDebugWindowUrl, openPtyDebugWindow } from "@/lib/ptydebug-window";

beforeEach(() => {
  created.length = 0;
  setFocus.mockClear();
  existing = null;
});

describe("detached-window: the label rule", () => {
  it("prefixes `detached_` — a window named otherwise gets no capabilities and renders blank", () => {
    expect(detachedWindowLabel("subagent", "a1").startsWith(DETACHED_PREFIX)).toBe(true);
  });

  it("sanitises everything that is not [a-zA-Z0-9] out of the id", () => {
    expect(detachedWindowLabel("ptydebug", "sess-1/2:3.4")).toBe("detached_ptydebug_sess_1_2_3_4");
  });

  it("is stable for the same id — that is what makes open-or-focus possible", () => {
    expect(detachedWindowLabel("subagent", "a1")).toBe(detachedWindowLabel("subagent", "a1"));
  });
});

describe("detached-window: the URL rule", () => {
  it("uses a QUERY param, never a #fragment (a fragment in WebviewUrl::App is mangled, s672)", () => {
    const url = detachedWindowUrl({ subagent: "a 1", parent: "s/1" });
    expect(url).toBe("index.html?subagent=a+1&parent=s%2F1");
    expect(url).not.toContain("#");
  });
});

describe("detached-window: open or focus", () => {
  it("creates the window with the caller's title and size when none exists", async () => {
    const label = await openDetachedWindow({
      kind: "demo",
      id: "x-1",
      params: { demo: "x-1" },
      title: "Demo",
      width: 800,
      height: 600,
    });
    expect(label).toBe("detached_demo_x_1");
    expect(created).toHaveLength(1);
    expect(created[0]!.opts).toMatchObject({
      url: "index.html?demo=x-1",
      title: "Demo",
      width: 800,
      height: 600,
      center: true,
    });
  });

  it("focuses the existing window instead of opening a second one", async () => {
    existing = { setFocus };
    const label = await openDetachedWindow({
      kind: "demo",
      id: "x-1",
      params: {},
      title: "Demo",
      width: 800,
      height: 600,
    });
    expect(label).toBe("detached_demo_x_1");
    expect(setFocus).toHaveBeenCalledOnce();
    expect(created).toHaveLength(0);
  });
});

describe("the two bindings still answer exactly what they answered before the merge", () => {
  it("subagent: label, url and the window it opens", async () => {
    expect(subagentWindowLabel("agent-7")).toBe("detached_subagent_agent_7");
    expect(subagentWindowUrl("sess-1", "agent-7")).toBe("index.html?subagent=agent-7&parent=sess-1");
    await openSubagentWindow("sess-1", "agent-7", "Worker J");
    expect(created[0]).toMatchObject({
      label: "detached_subagent_agent_7",
      opts: { title: "Subagent — Worker J", width: 960, height: 640 },
    });
  });

  it("ptydebug: label, url and the window it opens", async () => {
    expect(ptyDebugWindowLabel("sess-1")).toBe("detached_ptydebug_sess_1");
    expect(ptyDebugWindowUrl("sess-1")).toBe("index.html?ptydebug=sess-1");
    await openPtyDebugWindow("0123456789abcdef");
    expect(created[0]).toMatchObject({
      label: "detached_ptydebug_0123456789abcdef",
      opts: { title: "Raw terminal — 01234567", width: 1100, height: 700 },
    });
  });
});
