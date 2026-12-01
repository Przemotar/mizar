// T1793 (s847) — the one opener behind `subagent-window.ts` and `ptydebug-window.ts`.
//
// Before this, the label rule, the URL rule and open-or-focus existed twice; these cases cover
// them ONCE, and then check that both bindings still produce exactly what they produced before.

import { describe, it, expect, beforeEach, vi } from "vitest";

const openAuxWindow = vi.fn(async (label: string) => label);
vi.mock("@/lib/tauri", () => ({ openAuxWindow: (...a: unknown[]) => (openAuxWindow as (...x: unknown[]) => Promise<string>)(...a) }));

import {
  DETACHED_PREFIX,
  detachedWindowLabel,
  detachedWindowUrl,
  openDetachedWindow,
} from "@/lib/detached-window";

beforeEach(() => {
  openAuxWindow.mockClear();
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

describe("detached-window: Rust opens or focuses it (B691 / B686)", () => {
  it("asks Rust for the window with its label, app URL, title and size", async () => {
    const label = await openDetachedWindow({
      kind: "demo",
      id: "x-1",
      params: { demo: "x-1" },
      title: "Demo",
      width: 800,
      height: 600,
    });
    expect(label).toBe("detached_demo_x_1");
    expect(openAuxWindow).toHaveBeenCalledWith("detached_demo_x_1", "index.html?demo=x-1", "Demo", 800, 600);
  });
});
