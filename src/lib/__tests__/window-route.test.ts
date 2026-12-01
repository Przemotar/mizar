// s839 obs 5 — the route a webview resolves from its own URL.
//
// The audit could not tell "the detached window mounts the main shell" from "the main window
// answered a query addressed to the detached one". These assertions settle the first half without
// a GUI: a `?detached=` URL resolves to the detached view and nothing else, so a detached window
// mounts `DetachedView` → `PaneShell` → `PtyLiveStatus`, and an AUQ card has somewhere to appear.

import { describe, it, expect } from "vitest";
import { resolveWindowRoute } from "../window-route";

describe("resolveWindowRoute", () => {
  it("mounts the pane for a detached session window", () => {
    expect(resolveWindowRoute("?detached=abc12345-dead-beef", "")).toEqual({
      kind: "detached",
      sessionId: "abc12345-dead-beef",
    });
  });

  it("keeps the legacy hash route working", () => {
    expect(resolveWindowRoute("", "#/detached/abc12345")).toEqual({
      kind: "detached",
      sessionId: "abc12345",
    });
  });

  it("prefers the narrower windows, which adopt no session", () => {
    // A subagent window needs BOTH params; one alone is not that window.
    expect(resolveWindowRoute("?subagent=worker&parent=sess-1&detached=sess-1", "")).toEqual({
      kind: "subagent",
      agentId: "worker",
      parentSessionId: "sess-1",
    });
    expect(resolveWindowRoute("?ptydebug=sess-1&detached=sess-1", "")).toEqual({
      kind: "ptydebug",
      sessionId: "sess-1",
    });
    expect(resolveWindowRoute("?subagent=worker", "")).toEqual({ kind: "main" });
  });

  // B691: the profiler window is its own route and adopts no session
  it("routes ?profiler=1 to the profiler window", () => {
    expect(resolveWindowRoute("?profiler=1", "")).toEqual({ kind: "profiler" });
    expect(resolveWindowRoute("?profiler=1&detached=sess-1", "")).toEqual({ kind: "profiler" });
    expect(resolveWindowRoute("?profiler=0", "")).toEqual({ kind: "main" });
  });

  it("falls back to the main shell only when nothing else matches", () => {
    expect(resolveWindowRoute("", "")).toEqual({ kind: "main" });
    expect(resolveWindowRoute("?detached=", "")).toEqual({ kind: "main" });
    expect(resolveWindowRoute("", "#/detached/")).toEqual({ kind: "main" });
  });
});
