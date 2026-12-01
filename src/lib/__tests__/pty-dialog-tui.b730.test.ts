// B730 (run task 12; measured live on Claude Code 2.1.332, B722's probe): /autocompact draws a slider -
// "Window: auto", a track with ▲ under the current stop, the stops, "←/→ to adjust · Enter to apply ·
// Esc to cancel". The card shows the stops as buttons; a stop moves the slider with ←/→, then Enter.
import { describe, expect, it } from "vitest";
import { dialogSelectPlan, parseDialogTui } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(120);
const AUTOCOMPACT = [
  "❯ /autocompact", RULE,
  "  Auto-compact window",
  "  Current setting for Haiku 5.5: auto", "",
  "  Auto-compact runs as the context nears this size, or your model's maximum context window if that is smaller.", "",
  "  The auto setting picks a window tuned for your model and is strongly recommended for the best cost and performance.",
  "  You can override it below.", "",
  "  ⚠ Auto-compact is off (see /config)", "",
  "  Window: auto",
  "  ─▲─────────────────────────────────────────────────────────────",
  "  auto  100k  200k  300k  400k  500k  600k  700k  800k  900k   1m", "",
  "  ←/→ to adjust · Enter to apply · Esc to cancel",
];

describe("B730: /autocompact's slider as a card", () => {
  it("the stops are the choices, the current one (Window: auto) selected, moved sideways", () => {
    const s = parseDialogTui(AUTOCOMPACT);
    expect(s?.title).toBe("Auto-compact window");
    expect(s?.axis).toBe("horizontal");
    expect(s?.options.map((o) => o.label)).toEqual(["auto", "100k", "200k", "300k", "400k", "500k", "600k", "700k", "800k", "900k", "1m"]);
    expect(s?.options.find((o) => o.selected)?.label).toBe("auto");
    expect(s?.body).toContain("⚠ Auto-compact is off (see /config)");
  });

  it("the caret's column decides when the value row names no stop", () => {
    const moved = AUTOCOMPACT.map((l) => (l === "  Window: auto" ? "  Window: 300k (custom)" : l.startsWith("  ─▲") ? "  ───────────────────▲───────────────────────────────────────────" : l));
    expect(parseDialogTui(moved)?.options.find((o) => o.selected)?.label).toBe("300k");
  });

  it("a stop three to the right: three Right arrows, then Enter; to the left: Left arrows", () => {
    expect(dialogSelectPlan(3, "horizontal")).toEqual([{ keys: "\x1b[C\x1b[C\x1b[C", delayMs: 0 }, { keys: "\r", delayMs: 150 }]);
    expect(dialogSelectPlan(-2, "horizontal")[0]!.keys).toBe("\x1b[D\x1b[D");
    expect(dialogSelectPlan(1)[0]!.keys).toBe("\x1b[B");
  });
});
