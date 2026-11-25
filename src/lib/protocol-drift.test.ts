// T1645 acceptance 1 - no unknown block kind is dropped without a log line (the in-app protocol log
// went with the owner's 2026-10-13 cleanup; the console line stays).

import { beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeAssistantMessage } from "./message-reducers";
import { KNOWN_ASSISTANT_BLOCKS, KNOWN_USER_BLOCKS, noteUnknownBlockKind, resetBlockKindMemo } from "./protocol-drift";

const SID = "session-under-test";

beforeEach(() => {
  resetBlockKindMemo();
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("an unrenderable block kind is logged", () => {
  it("writes a console line naming the kind, with the raw block", () => {
    const raw = { type: "server_tool_use", name: "web_search" };
    noteUnknownBlockKind(SID, "assistant", "server_tool_use", raw);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("unknown assistant block kind"), "server_tool_use", raw);
  });

  it("reports a kind ONCE per session - a new kind arrives on every message of a turn", () => {
    noteUnknownBlockKind(SID, "assistant", "redacted_thinking", { type: "redacted_thinking" });
    noteUnknownBlockKind(SID, "assistant", "redacted_thinking", { type: "redacted_thinking" });
    noteUnknownBlockKind(SID, "assistant", "redacted_thinking", { type: "redacted_thinking" });
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("keeps the kinds apart - a second unknown kind is its own line", () => {
    noteUnknownBlockKind(SID, "assistant", "redacted_thinking", {});
    noteUnknownBlockKind(SID, "assistant", "server_tool_use", {});
    expect(console.warn).toHaveBeenCalledTimes(2);
  });
});

describe("the assistant reducer reports drift to its caller", () => {
  it("calls back with the kind and the raw block, and still renders a labelled placeholder", () => {
    const seen: Array<[string, unknown]> = [];
    const out = finalizeAssistantMessage(
      [],
      {
        type: "assistant",
        message: { id: "m1", content: [{ type: "server_tool_use", id: "s1", name: "web_search" }] },
      },
      (kind, raw) => seen.push([kind, raw]),
    );
    expect(seen.map(([k]) => k)).toEqual(["server_tool_use"]);
    // The placeholder is the OTHER half of the rule: the operator sees something changed, and the
    // raw block stays inspectable rather than reading like JSON the agent typed.
    const text = out[0]!.contentBlocks[0] as { type: "text"; text: string };
    expect(text.text).toContain("server_tool_use");
  });

  it("stays silent on the kinds it renders", () => {
    const seen: string[] = [];
    finalizeAssistantMessage(
      [],
      {
        type: "assistant",
        message: {
          id: "m2",
          content: [
            { type: "text", text: "hi" },
            { type: "thinking", thinking: "hm" },
            { type: "tool_use", id: "t1", name: "Read", input: {} },
          ],
        },
      },
      (kind) => seen.push(kind),
    );
    expect(seen).toEqual([]);
  });
});

describe("the known-kind lists match what the corpus contains", () => {
  // Measured: 60 most-recent transcripts, 26 694 lines. assistant = tool_use/thinking/text,
  // user = tool_result/text/image, nothing else. A list that drifts from the corpus turns this
  // whole mechanism into noise, so the fact is asserted rather than left in a comment.
  it("assistant", () => expect([...KNOWN_ASSISTANT_BLOCKS].sort()).toEqual(["text", "thinking", "tool_use"]));
  it("user", () => expect([...KNOWN_USER_BLOCKS].sort()).toEqual(["image", "text", "tool_result"]));
});
