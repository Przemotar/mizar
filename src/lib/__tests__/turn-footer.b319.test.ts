// B319 (Mac QA run, CC 2.1.309): the turn's done line printed Mizar's own random verb
// ("✻ Forged for 3s") where Claude Code's screen said "✻ Baked for 3s · done 3:34 PM". The verb is in
// no transcript record (`system/turn_duration` carries `durationMs` only), so it is read from the
// done line Claude Code draws, the duration it shows checked against the one the footer prints.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, afterEach, vi } from "vitest";
import { ccDoneVerb } from "../turn-duration";
import { registerScreenReader } from "../pty-screen-registry";
import { handleStreamEvent, CC_DONE_LINE_LATE_MS } from "@/components/stream-view/handle-stream-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";

const screen = (name: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.split("\n");

describe("B319 Claude Code's verb from its done line", () => {
  it("reads the verb of the done line whose duration matches", () => {
    // 2.1.274, no rules around the input box: the lowest prompt row is the box
    expect(ccDoneVerb(screen("stream-reply-code-2.1.274.txt"), 1_300)).toBe("Brewed");
    // a ruled box, a trailing note after the clock
    const box = ["─".repeat(40), "❯ ", "─".repeat(40)];
    expect(ccDoneVerb(["❯ go", "", "✻ Brewed for 1s · done 15:00 · 1 shell still running", "", ...box], 1_000)).toBe("Brewed");
    // CC rounds or floors: both seconds are accepted
    expect(ccDoneVerb(["✻ Baked for 3s · done 3:34 PM"], 2_600)).toBe("Baked");
    expect(ccDoneVerb(["✻ Worked for 1m 24s · done 3:34 PM"], 84_100)).toBe("Worked");
  });

  it("is localisation-proof: the one word before ' for ', any letters, no 'done' needed", () => {
    expect(ccDoneVerb(["✻ Flambéed for 5s · fertig 15:34"], 5_000)).toBe("Flambéed");
    expect(ccDoneVerb(["✻ Baked for 5s"], 5_000)).toBe("Baked");
  });

  it("reads only the current turn: an earlier turn's line, above the prompt echo, is never taken", () => {
    // compact-done: "Sautéed for 21s" closed the turn above "❯ /compact"
    expect(ccDoneVerb(screen("compact-done.txt"), 21_400)).toBeNull();
    // confirm-switch-model: "Brewed for 3s" is above "❯ /model"; echoed-numbered-list: "Crunched for
    // 8s" is above the operator's next (echoed) message
    expect(ccDoneVerb(screen("confirm-switch-model-2.1.284.txt"), 3_000)).toBeNull();
    expect(ccDoneVerb(screen("echoed-numbered-list-2.1.284.txt"), 8_200)).toBeNull();
    // no ruled box and a typed (non-empty) lowest prompt row: it is the echo, the scan ends there
    expect(ccDoneVerb(["✻ Baked for 2s · done 3:34 PM", "", "❯ next question"], 2_000)).toBeNull();
    // same whole seconds, current line not drawn yet: the earlier turn's verb is not taken
    const box = ["─".repeat(40), "❯ ", "─".repeat(40), "  ⏵⏵ accept edits on"];
    expect(ccDoneVerb(["✻ Cooked for 2s · done 3:57 PM", "", "❯ next", "", "● Sure.", "", ...box], 2_000)).toBeNull();
    expect(ccDoneVerb(["❯ next", "", "● Sure.", "", "✻ Crunched for 2s · done 3:58 PM", "", ...box], 2_000)).toBe("Crunched");
  });

  it("does not read a prompt echo, a reply's indented text or a draft in the input box", () => {
    expect(ccDoneVerb(["❯ wait for 5s then say hi"], 5_000)).toBeNull();
    expect(ccDoneVerb(["● Done:", "  ✓ Waited for 3s"], 3_000)).toBeNull();
    expect(ccDoneVerb(["  ✻ Baked for 3s · done 3:34 PM"], 3_000)).toBeNull();
    const draft = ["❯ go", "", "✻ Baked for 2s · done 3:34 PM", "", "─".repeat(40), "❯ Retry for 2s", "─".repeat(40)];
    expect(ccDoneVerb(draft, 2_000)).toBe("Baked");
    // another of CC's spinner glyphs
    expect(ccDoneVerb(["✶ Brewed for 4s · done 9:00"], 4_000)).toBe("Brewed");
  });

  it("takes only the lowest done line: an older turn's line is not this turn's", () => {
    // permission-bash-2.1.295: "Baked for 1s" belongs to the turn above; this one is still running
    expect(ccDoneVerb(screen("permission-bash-2.1.295.txt"), 2_000)).toBeNull();
    const twoTurns = ["✻ Cooked for 2s · done 3:57 PM", "", "✻ Crunched for 3s · done 3:58 PM", "", "─".repeat(40), "❯ ", "─".repeat(40)];
    expect(ccDoneVerb(twoTurns, 3_000)).toBe("Crunched");
    expect(ccDoneVerb(twoTurns, 2_000)).toBeNull();
  });

  it("does not read the live spinner, the thinking row or the activity summary", () => {
    expect(ccDoneVerb(["✻ Baking… (3s · ↓ 20 tokens · esc to interrupt)"], 3_000)).toBeNull();
    expect(ccDoneVerb(["∴ Thought for 3s (ctrl+o to expand)"], 3_000)).toBeNull();
    expect(ccDoneVerb(["● Thinking for 3s, reading 2 files"], 3_000)).toBeNull();
    expect(ccDoneVerb([], 3_000)).toBeNull();
  });
});

describe("B319 the footer takes Claude Code's verb", () => {
  let unregister: (() => void) | null = null;
  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  function footerFor(lines: string[] | null, durationMs: number, messages: { current: unknown[] } = { current: [] }): string {
    if (lines) unregister = registerScreenReader("sid-b319", () => ({ lines, dimRows: lines.map(() => false) }));
    const appended: string[] = [];
    const ref = <T,>(current: T) => ({ current });
    const ctx = {
      tab: { tabId: "tab-b319" },
      sessionId: "sid-b319",
      setMessages: (f: (prev: unknown[]) => unknown[]) => {
        messages.current = f(messages.current);
      },
      setSpinnerPhase: () => {},
      setTurnState: () => {},
      setPtyActivity: () => {},
      dispatchAuq: () => {},
      appendSystemMsg: (text: string) => {
        appended.push(text);
        messages.current = [...messages.current, { id: "f", role: "system", contentBlocks: [{ type: "system", text }] }];
      },
      partialBuffer: ref(new Map()),
      pendingSkillBodyRef: ref(null),
      compactCardIdRef: ref(null),
      turnStartedAtRef: ref(null),
      interruptPendingRef: ref(false),
    } as unknown as StreamEventContext;
    handleStreamEvent(ctx, { type: "result", duration_ms: durationMs } as never);
    return appended[0] ?? "";
  }

  it("prints the verb Claude Code drew", () => {
    expect(footerFor(["❯ go", "● Done.", "", "✻ Zigzagged for 3s · done 3:34 PM", "", "❯ "], 3_200)).toMatch(/^✻ Zigzagged for 3s/);
  });

  it("falls back to its own verb with no screen, or no matching line", () => {
    expect(footerFor(null, 3_200)).toMatch(/^✻ \p{L}+ for 3s/u);
    expect(footerFor(["✻ Zigzagged for 9s · done 3:34 PM"], 3_200)).not.toMatch(/Zigzagged/);
  });

  it("takes the verb late when Claude Code draws the line just after the record", () => {
    vi.useFakeTimers();
    try {
      const lines = ["❯ go", "● Done.", "", "❯ "];
      const messages = { current: [] as unknown[] };
      const first = footerFor(lines, 3_200, messages);
      expect(first).not.toMatch(/Zigzagged/);
      lines.splice(2, 0, "✻ Zigzagged for 3s · done 3:34 PM");
      vi.advanceTimersByTime(CC_DONE_LINE_LATE_MS);
      const row = messages.current[0] as { contentBlocks: { text: string }[] };
      expect(row.contentBlocks[0]!.text).toMatch(/^✻ Zigzagged for 3s/);
    } finally {
      vi.useRealTimers();
    }
  });
});
