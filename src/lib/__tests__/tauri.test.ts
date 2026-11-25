import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the Tauri IPC seam. tauri.ts is a thin marshalling layer; these tests guard the
// CONTRACTS (command name + arg shape + null-coalescing + listen payload-unwrap), not Rust behavior.
const invokeMock = vi.fn();
const listenMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: (...a: unknown[]) => listenMock(...a) }));

import {
  getObservabilityLog,
  listenObservabilityEvents,
  searchSessions,
  spawnSession,
  readFilePreview,
} from "../tauri";

beforeEach(() => {
  invokeMock.mockReset();
  listenMock.mockReset();
});

describe("tauri invoke wrappers — command name + arg marshalling", () => {
  it("getObservabilityLog coalesces an absent sessionId to null", async () => {
    invokeMock.mockResolvedValue([]);
    await getObservabilityLog("s1");
    expect(invokeMock).toHaveBeenLastCalledWith("get_observability_log", { sessionId: "s1" });
    await getObservabilityLog();
    expect(invokeMock).toHaveBeenLastCalledWith("get_observability_log", { sessionId: null });
  });

  it("getObservabilityLog returns invoke's resolved value untouched", async () => {
    const events = [{ kind: "tool" }];
    invokeMock.mockResolvedValue(events);
    await expect(getObservabilityLog("s1")).resolves.toBe(events);
  });


  it("searchSessions coalesces an absent agentFilter to null", async () => {
    invokeMock.mockResolvedValue([]);
    await searchSessions("hello");
    expect(invokeMock).toHaveBeenLastCalledWith("search_sessions", { query: "hello", agentFilter: null });
    await searchSessions("hello", "alpha");
    expect(invokeMock).toHaveBeenLastCalledWith("search_sessions", { query: "hello", agentFilter: "alpha" });
  });

  it("spawnSession coalesces absent overrides to null and forwards them when present", async () => {
    invokeMock.mockResolvedValue({});
    await spawnSession("agentX");
    expect(invokeMock).toHaveBeenLastCalledWith("spawn_session", { agentId: "agentX", overrides: null });
    const ov = { effort: "xhigh", model: "opus-4-8" };
    await spawnSession("agentX", ov);
    expect(invokeMock).toHaveBeenLastCalledWith("spawn_session", { agentId: "agentX", overrides: ov });
  });

  it("readFilePreview coalesces an absent agentId to null", async () => {
    invokeMock.mockResolvedValue("");
    await readFilePreview("/abs/path");
    expect(invokeMock).toHaveBeenLastCalledWith("read_file_preview", { path: "/abs/path", agentId: null, cwd: null });
  });
});

describe("tauri listen wrappers — event name + payload unwrap + unlisten passthrough", () => {
  it("listenObservabilityEvents subscribes to the right event and unwraps .payload", async () => {
    const unlisten = vi.fn();
    listenMock.mockResolvedValue(unlisten);
    const cb = vi.fn();
    const ret = await listenObservabilityEvents(cb);
    expect(listenMock).toHaveBeenCalledWith("claude:observability-event", expect.any(Function));
    const handler = listenMock.mock.calls[0]![1] as (e: { payload: unknown }) => void;
    const payload = { kind: "skill", session_id: "s1" };
    handler({ payload });
    expect(cb).toHaveBeenCalledWith(payload);
    expect(ret).toBe(unlisten); // returns the unlisten fn for cleanup
  });
});
