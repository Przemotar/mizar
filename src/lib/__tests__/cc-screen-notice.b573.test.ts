// B573 (g) (QA C43, Claude Code 2.1.329): the notice that MCP server choices hold for this session
// only sits right above the prompt box, cut at the screen's width, in no transcript record.
import { describe, expect, it } from "vitest";
import { extractScreenNotice } from "@/lib/cc-screen-notice";

const RULE = "─".repeat(80);
const HEAD = "your MCP server choices apply to this session only";
const TAIL = "· to persist, add them to enabledMcpjsonServers in ~/.claude/settings.json";
const WHOLE = `Your MCP server choices apply to this session only (workspace not explicitly trusted; .claude/settings.local.json is gated) ${TAIL}`;
const GATED = `${HEAD} (workspace not explicitly trusted; .claude/settings.local.json is gated)`;

// the bottom of the QA C43 screen (names mocked): the notice row(s), cut by Claude Code, above the box
const screen = (...above: string[]) => [" ▐▛███▛█   Claude Code v2.1.329", "   /mock/alpha", "", "", ...above.map((r) => `  ${r}`), RULE, '❯ Try "fix typecheck errors"', RULE, "  ⏸ manual mode on"];
const text = (lines: string[]) => extractScreenNotice(lines)?.text ?? null;

describe("extractScreenNotice", () => {
  it("reads the MCP session-only notice above the prompt box, its cut tail made whole once, keyed by its kind", () => {
    // the C43 row at 200 columns
    const read = extractScreenNotice(screen(`${GATED} · to persist, add them to enabledMcpjsonServers in ~/.claude/settings.j…`));
    expect(read).toEqual({ key: HEAD, text: WHOLE });
    // other widths cut elsewhere: the same notice (one key), the tail never twice
    expect(text(screen(`${GATED} · to p…`))).toBe(WHOLE);
    expect(text(screen(`${GATED} ·…`))).toBe(WHOLE);
    expect(text(screen(`${HEAD} (workspace not expl…`))).toBe(`Your MCP server choices apply to this session only ${TAIL}`);
    expect(extractScreenNotice(screen(`${GATED} · to p…`))?.key).toBe(read?.key);
    // the words in a reply: higher up, or with another reply line between them and the box - not it
    expect(extractScreenNotice(screen(`● ${GATED} …`, "", ""))).toBeNull();
    expect(extractScreenNotice(screen(GATED, "and that is what the notice says."))).toBeNull();
    expect(extractScreenNotice(screen("✻ Baked for 3s · done 9:00"))).toBeNull();
  });

  it("B871: /buddy's answer (2.1.352), without the mark that folds it away", () => {
    const read = extractScreenNotice(screen(`Buddies need fullscreen. Run /tui fullscreen.${" ".repeat(30)}[-]`));
    expect(read).toEqual({ key: "Buddies need fullscreen.", text: "Buddies need fullscreen. Run /tui fullscreen." });
  });
});
