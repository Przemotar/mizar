import { describe, it, expect } from "vitest";
import { parseStreamLine, isKnownStreamEventType, isSilentSystemSubtype, KNOWN_STREAM_EVENT_TYPES } from "../stream-json";

describe("parseStreamLine", () => {
  it("parses system init event", () => {
    const line = JSON.stringify({
      type: "system", subtype: "init", session_id: "abc", model: "claude-opus-4-7", tools: ["Read", "Edit"]
    });
    const evt = parseStreamLine(line);
    expect(evt?.type).toBe("system");
    if (evt?.type === "system" && evt.subtype === "init") {
      expect(evt.model).toBe("claude-opus-4-7");
      expect(evt.tools).toEqual(["Read", "Edit"]);
    }
  });

  it("parses assistant text message", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        id: "msg_1", role: "assistant", model: "claude-opus-4-7",
        content: [{ type: "text", text: "Hello" }]
      }
    });
    const evt = parseStreamLine(line);
    expect(evt?.type).toBe("assistant");
    if (evt?.type === "assistant") {
      expect(evt.message.content[0]).toEqual({ type: "text", text: "Hello" });
    }
  });

  it("parses tool_use event", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        id: "msg_2", role: "assistant", model: "claude-opus-4-7",
        content: [{ type: "tool_use", id: "tool_1", name: "Edit", input: { file_path: "/foo" } }]
      }
    });
    const evt = parseStreamLine(line);
    expect(evt?.type).toBe("assistant");
    if (evt?.type === "assistant") {
      const block = evt.message.content[0];
      expect(block.type).toBe("tool_use");
      if (block.type === "tool_use") {
        expect(block.name).toBe("Edit");
        expect(block.input.file_path).toBe("/foo");
      }
    }
  });

  it("parses stream_event token delta", () => {
    const line = JSON.stringify({
      type: "stream_event",
      message_id: "msg_3",
      event: { delta: { type: "text_delta", text: "Hello " } }
    });
    const evt = parseStreamLine(line);
    expect(evt?.type).toBe("stream_event");
    if (evt?.type === "stream_event") {
      expect(evt.event.delta?.text).toBe("Hello ");
    }
  });

  it("returns null on malformed JSON (defensive)", () => {
    expect(parseStreamLine("not json")).toBeNull();
    expect(parseStreamLine("")).toBeNull();
    expect(parseStreamLine("   ")).toBeNull();
  });

  it("returns null on partial JSON (incomplete line)", () => {
    expect(parseStreamLine("{\"type\":\"sys")).toBeNull();
  });
});

// T607 #5: defensive parser — protocol-drift resilience. A future Claude Code
// release may emit a top-level event type the launcher doesn't handle (valid
// JSON, unknown `type`). Such an event must be surfaced loudly, never dropped
// silently. The classifier is the unit-testable core of that safeguard.
describe("isKnownStreamEventType (defensive parser, T607 #5)", () => {
  it("recognizes every handled top-level event type", () => {
    for (const t of ["system", "assistant", "user", "stream_event", "result"]) {
      expect(isKnownStreamEventType(t)).toBe(true);
    }
  });

  it("rejects an unknown / future event type (protocol drift)", () => {
    expect(isKnownStreamEventType("checkpoint")).toBe(false);
    expect(isKnownStreamEventType("todo")).toBe(false);
    expect(isKnownStreamEventType("compact_boundary")).toBe(false);
  });

  it("rejects empty / nullish input without throwing (defensive)", () => {
    expect(isKnownStreamEventType("")).toBe(false);
    expect(isKnownStreamEventType(undefined as unknown as string)).toBe(false);
    expect(isKnownStreamEventType(null as unknown as string)).toBe(false);
  });

  it("KNOWN_STREAM_EVENT_TYPES lists exactly the handled types", () => {
    // s790: grew from six to eight. `permission-mode` and `attachment` are now forwarded by the
    // Rust transcript filter, so they MUST be listed here — an unlisted type renders the
    // "unknown event type" warning, and this session deliberately made that warning louder.
    // The list stays exhaustive rather than a "contains" check: a type reaching the UI without a
    // branch to handle it is precisely the drift this guard exists to catch.
    expect([...KNOWN_STREAM_EVENT_TYPES].sort()).toEqual([
      "ai-title", // s825 N5-a — forwarded so a live pane can take CC's own session title
      "assistant",
      "attachment",
      "permission-mode",
      // T1748 (s832) — forwarded for `enqueue` only: the user's message typed while the agent was
      // working. CC writes no `user` record for those, so 13 of his messages that day had no bubble.
      "queue-operation",
      "rate_limit_event",
      "result",
      "stream_event",
      "system",
      "user",
    ]);
  });
});

// s825 F4 (audit shot 12): CC 2.1.263 emits `system/not_ready_warning` while a session is still
// coming up. It was not on the silent list, so every spawn printed a "unhandled system subtype"
// warn row in the Raw-protocol view — a false drift alarm on a known, actionless event.
describe("isSilentSystemSubtype (s825 F4)", () => {
  // R04 (review 2026-09-29): not_ready_warning is the LAUNCHER's own warning (sessions.rs), and it is
  // the only sign a fresh install gives that Claude Code sits on a first-run screen. Rendered now.
  it("not_ready_warning is no longer silent (R04)", () => {
    expect(isSilentSystemSubtype("not_ready_warning")).toBe(false);
  });
  it("keeps the previously silent subtypes silent", () => {
    for (const s of ["turn_duration", "hook_started", "hook_response"]) {
      expect(isSilentSystemSubtype(s)).toBe(true);
    }
  });

  it("stop_hook_summary and away_summary are NO LONGER silent — they render now (T1748)", () => {
    // Leaving them on the silent list would mean a hook error that stopped a turn stays invisible
    // AND raises no drift alarm: silence twice over.
    expect(isSilentSystemSubtype("stop_hook_summary")).toBe(false);
    expect(isSilentSystemSubtype("away_summary")).toBe(false);
  });
  it("still flags a genuinely unknown subtype (the drift alarm must stay armed)", () => {
    expect(isSilentSystemSubtype("some_new_cc_subtype")).toBe(false);
    expect(isSilentSystemSubtype("")).toBe(false);
    expect(isSilentSystemSubtype(undefined)).toBe(false);
  });
});
