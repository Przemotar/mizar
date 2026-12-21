// B875 B883 (code review 2026-12-21), on Claude Code 2.1.352's own screens (auq-*-2.1.352).
// B875: the second Enter of a Confirm (a one-question form swallows the first) went out for a form of
// several questions too: one that was only slow then answered the next question by itself.
// B883: an own answer takes the place of the label "Type something else", the one sign the card knew
// the new layout by, so it offered "Chat about this", which Claude Code 2.1.339+ does not draw.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { driveAuqAction } from "../auq-driver";
import { isChatExitOption, mergeAuqMenus, parseAuqMenu, withChatExitRow, type AuqMenu } from "../pty-auq";

const screen = (name: string, v = "2.1.352") => parseAuqMenu(readFileSync(join(__dirname, "..", "tui-fixtures", `${name}-${v}.txt`), "utf8").split("\n---\n")[1]!.split("\n"))!;
const ON_NEXT = screen("auq-ms-caret-on-submit");
const NEXT_QUESTION: AuqMenu = { ...screen("auq-multiselect"), header: "Which size?", tabTitles: ON_NEXT.tabTitles };

describe("B875: Confirm in a form of several questions", () => {
  it("sends one Enter to a Claude Code that answers after 1.65 s", async () => {
    expect(ON_NEXT.tabTitles!.length).toBeGreaterThan(1);
    const sent: string[] = [];
    let now = 0;
    let entered = -1;
    const deps = {
      send: async (k: string) => {
        sent.push(k);
        if (k === "\r" && entered < 0) entered = now;
      },
      screen: () => (entered >= 0 && now - entered >= 1650 ? NEXT_QUESTION : ON_NEXT),
      sleep: async (ms: number) => void (now += ms),
      now: () => now,
    };
    expect(await driveAuqAction({ kind: "confirm" }, deps)).toEqual({ ok: true, outcome: "advanced" });
    expect(sent).toEqual(["\r"]);
  });
});

describe("B883: no 'Chat about this' where Claude Code draws none", () => {
  const exits = (m: AuqMenu) => withChatExitRow(m).options.filter((o) => isChatExitOption(o.label)).length;
  const asked = (typed: AuqMenu, multiSelect: boolean): AuqMenu => ({
    header: typed.header,
    options: typed.options.slice(0, 2).map((o) => ({ ...o, selected: false })),
    tabTitles: typed.tabTitles,
    multiSelect,
    preamble: undefined,
  });

  it.each([["auq-ms-typed-text", true], ["auq-ss-typed-text", false]] as const)("%s: an own answer typed", (name, multi) => {
    const typed = screen(name);
    expect(exits(typed)).toBe(0);
    const card = mergeAuqMenus([asked(typed, multi)], typed)!;
    expect(card.options).toHaveLength(3);
    expect(exits(card)).toBe(0);
  });

  it("an older Claude Code's typed answer keeps its exit row, once", () => {
    const old = screen("auq-ms-typed-text", "2.1.285");
    expect(exits(old)).toBe(1);
    expect(exits(asked(old, true))).toBe(1);
  });
});
