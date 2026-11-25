// @vitest-environment jsdom
//
// B255 (owner 2026-10-19: "it changes, but at once restores it globally and breaks nothing"): a
// launcher `/model` / `/effort` goes out only behind the guard that puts Claude Code's user-wide
// default back. A QA run's `/model haiku` had left the owner's default on Haiku.

import { describe, it, expect, beforeEach, vi } from "vitest";

const calls: string[] = [];
let guardFails = false;
vi.mock("@/lib/tauri", () => ({
  guardCcGlobalDefault: vi.fn(async () => {
    calls.push("guard");
    if (guardFails) throw new Error("no home dir");
  }),
  writeSession: vi.fn(async (_sid: string, text: string) => {
    calls.push(`write ${text}`);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { clearLegacyRestoreMemory, sendSessionOnly } from "../cc-global-default";

beforeEach(() => {
  calls.length = 0;
  guardFails = false;
  window.localStorage.clear();
});

describe("sendSessionOnly", () => {
  it("arms the guard BEFORE the command reaches Claude Code", async () => {
    await sendSessionOnly("s1", "/model claude-haiku-5-5");
    expect(calls).toEqual(["guard", "write /model claude-haiku-5-5"]);
  });

  it("sends nothing when the guard cannot be armed (the caller restarts with --model instead)", async () => {
    guardFails = true;
    await expect(sendSessionOnly("s1", "/effort high")).rejects.toThrow("no home dir");
    expect(calls).toEqual(["guard"]);
  });
});

describe("the s827 restore memory", () => {
  it("is dropped, so a stale value is never offered again", () => {
    window.localStorage.setItem("lc-cc-prev-default:model", JSON.stringify({ value: "claude-opus-5-5" }));
    window.localStorage.setItem("lc-cc-prev-default:effort", JSON.stringify({ value: "high" }));
    window.localStorage.setItem("other", "kept");
    clearLegacyRestoreMemory();
    expect(window.localStorage.getItem("lc-cc-prev-default:model")).toBeNull();
    expect(window.localStorage.getItem("lc-cc-prev-default:effort")).toBeNull();
    expect(window.localStorage.getItem("other")).toBe("kept");
  });
});
