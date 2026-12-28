import { describe, expect, it } from "vitest";
import { changesByTurn } from "../session-changes";
import type { RenderedMessage } from "../claude-session";

const edit = (id: string, path: string, from: string, to: string, state: "ok" | "failed" | "open" = "ok"): RenderedMessage => ({
  id, role: "assistant", timestamp: 1, finalized: true,
  contentBlocks: [{ type: "tool_use", toolUseId: id, toolName: "Edit", input: { file_path: path, old_string: from, new_string: to }, ...(state === "open" ? {} : { result: { content: "", isError: state === "failed" } }) }] as never,
});
const end = (id: string): RenderedMessage => ({ id, role: "system", timestamp: 2, finalized: true, contentBlocks: [{ type: "system", text: "✻ Baked for 3s · done 3:34 PM" }] as never });

describe("B911 - what each turn changed", () => {
  it("stands at the turn's last line, a file once with all its calls, the most changed first", () => {
    const m = changesByTurn([edit("a", "/w/one.ts", "a", "b"), edit("b", "/w/two.ts", "a", "b\nc\nd"), edit("c", "/w/one.ts", "x", "y"), end("t1"), edit("d", "/w/three.ts", "a", "b"), end("t2")], "/w");
    expect(m.get("t1")!.files.map((f) => [f.path, f.added, f.removed])).toEqual([["/w/one.ts", 2, 2], ["/w/two.ts", 3, 1]]);
    expect([m.get("t1")!.added, m.get("t1")!.removed]).toEqual([5, 3]);
    expect(m.get("t2")!.files.map((f) => f.path)).toEqual(["/w/three.ts"]);
  });

  it("leaves out what failed, what still waits and what lies outside the folder", () => {
    expect(changesByTurn([edit("a", "/w/a.ts", "a", "b", "failed"), edit("b", "/w/b.ts", "a", "b", "open"), edit("c", "/x/c.ts", "a", "b"), end("t1")], "/w").size).toBe(0);
  });
});
