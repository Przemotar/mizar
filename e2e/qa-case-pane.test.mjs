// B855: qa-run keeps a case on its own pane, reads only Claude Code's answer in a wait, samples on
// Windows too and finds the trust case a folder no trusted parent covers. The texts below are the
// 12.12 run's own (C30, C32-C35, C49, C54, C41).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  CLICK_AGAIN_MS,
  LAST_PANE_SELECTOR,
  afterLastSent,
  anchorOf,
  fillCaseScript,
  fillPaneSelector,
  newPaneIds,
  paneSelector,
  queryInPage,
  sampleVerdict,
  screenBody,
  sentPattern,
  shouldClickRow,
  trustedAncestor,
  waitHit,
  waitScope,
} from "./qa-case-pane.mjs";

describe("B855 (1): one pane per case", () => {
  it("clicks the row first, never again while a pane of the case is in the grid", () => {
    expect(shouldClickRow({ sinceClickMs: null, newPanes: 0 })).toBe(true);
    expect(shouldClickRow({ sinceClickMs: 5000, newPanes: 0 })).toBe(false);
    // C30 / C35: the session was not listed yet at 20 s, but its pane was starting - no second click
    expect(shouldClickRow({ sinceClickMs: CLICK_AGAIN_MS + 1, newPanes: 1 })).toBe(false);
    expect(shouldClickRow({ sinceClickMs: 60000, newPanes: 2 })).toBe(false);
    // the first click left nothing at all: one more
    expect(shouldClickRow({ sinceClickMs: CLICK_AGAIN_MS, newPanes: 0 })).toBe(true);
  });
  it("tells the case's panes from the ones that were there before it", () => {
    expect(newPaneIds(["t1", "t2"], ["t1", "t2", "t9"])).toEqual(["t9"]);
    expect(newPaneIds(["t1"], ["t7", "t1", "t8"])).toEqual(["t7", "t8"]);
    expect(newPaneIds(["t1"], ["t1", ""])).toEqual([]);
    // the macOS channel counts: #1..#n
    expect(newPaneIds(["#1"], ["#1", "#2", "#3"])).toEqual(["#2", "#3"]);
  });
  it("addresses a pane by its tab id, quoted", () => {
    expect(paneSelector("tab-3")).toBe('.lc-grid > .lc-pane[data-pane-tab="tab-3"]');
    expect(paneSelector('a"b')).toBe('.lc-grid > .lc-pane[data-pane-tab="a\\"b"]');
  });
  it("gives an eval the case's pane as $PANE beside $SID and $DIR", () => {
    const sel = paneSelector("t5");
    const src = fillCaseScript("$PANE.querySelector('[data-testid=composer]')?.value + '$SID' + '$DIR'", { sid: "s-1", dir: "C:\\q\\C49", paneSel: sel });
    expect(src).toBe(`document.querySelector(${JSON.stringify(sel)}).querySelector('[data-testid=composer]')?.value + 's-1' + 'C:\\\\q\\\\C49'`);
    // the script is valid JS and reads THAT pane
    const panes = { [sel]: { querySelector: () => ({ value: "mine" }) } };
    const document = { querySelector: (q) => panes[q] ?? { querySelector: () => ({ value: "another pane" }) } };
    expect(new Function("document", `return ${src}`)(document)).toBe("mines-1C:\\q\\C49");
    expect(fillPaneSelector("$PANE [data-testid=transcript]", LAST_PANE_SELECTOR)).toBe(".lc-grid > :nth-last-child(1 of .lc-pane) [data-testid=transcript]");
  });
  it("C49 and C54 in the catalogue read the case's pane, not document's first match", () => {
    const cat = JSON.parse(readFileSync(new URL("../docs/qa/b250/CATALOG.json", import.meta.url), "utf8"));
    const steps = (id) => cat.find((c) => c.id === id).steps;
    for (const s of steps("C49").filter((x) => x.eval !== undefined || x.expect_eval !== undefined)) {
      const src = String(s.eval ?? s.expect_eval);
      if (/read_resume_transcript/.test(src)) continue; // the app's IPC, no DOM
      expect(src).toMatch(/\$PANE/);
      expect(src).not.toMatch(/document\.querySelector/);
    }
    for (const s of steps("C49").filter((x) => x.click)) expect(s.click.startsWith("$PANE ")).toBe(true);
    const sample = steps("C54").find((x) => x.sample);
    expect(sample.sample.startsWith("$PANE ")).toBe(true);
    for (const sel of Object.values(sample.more)) expect(sel.startsWith("$PANE ")).toBe(true);
  });
});

describe("B855 (2, 3): a wait_for reads only Claude Code's answer to the latest message", () => {
  it("does not match the words the case sent (C33, C32, C35, C15)", () => {
    const c33 = "Run `sleep 30` with the Bash tool (not in the background), then reply 'finished'.";
    expect(waitHit(/sleep 30/i, `header\n${c33}\n16:58\nCopy\n`, [c33])).toBe(false);
    // the bubble drew the inline code without its backticks
    expect(waitHit(/sleep 30/i, "Run sleep 30 with the Bash tool (not in the background), then reply 'finished'.\n", [c33])).toBe(false);
    // the tool row after it does
    expect(waitHit(/sleep 30/i, `${c33}\nBash sleep 30\nRunning…`, [c33])).toBe(true);
    const c32 = "Use the Agent tool (general-purpose, not in the background) to read README.md and then run `sleep 20` with Bash, and report the README's first line. Then reply with that line.";
    expect(waitHit(/general-purpose|Agent/i, `${c32}\n16:59`, [c32])).toBe(false);
    expect(waitHit(/general-purpose|Agent/i, `${c32}\nAgent general-purpose: read README`, [c32])).toBe(true);
    const c15 = "Call the EnterPlanMode tool. Then, without reading any file, call ExitPlanMode with this plan: '1. Create plan-out.txt containing the word done.'";
    expect(waitHit(/Would you like to proceed|plan mode|Enter plan mode/i, c15, [c15])).toBe(false);
  });
  it("a queued message shown again in the tray does not count (C35)", () => {
    const sent = ["Run `sleep 20` with the Bash tool, then reply 'slept'.", "After that, say the word 'queued-one'.", "Also say the word 'queued-two'."];
    const pane = `${sent[0]}\nBash sleep 20\nQueued\n${sent[1]}\n${sent[2]}`;
    expect(waitHit(/sleep 20/i, pane, sent.slice(0, 1))).toBe(true);
    expect(waitHit(/queued-one/i, pane, sent)).toBe(false);
  });
  it("an earlier turn's done line does not count (C34 07-seen)", () => {
    const first = "Write the numbers 1 to 200, one per line.";
    const second = "Write the numbers 1 to 5, one per line.";
    const sent = [first, second];
    // the pane at 07-seen: the second message not drawn yet, the first turn's done line below the first
    const pane07 = `Rewind to here\n\n${first}${first}\n\n16:58\nCopy\n1\n2\n200\n· done 16:58\n`;
    expect(waitHit(/· done \d/i, pane07, sent)).toBe(false);
    // Claude Code's own screen at 07-seen: the second prompt is there, its turn still running
    const screen07 = screenBody("0037|  200\n0038|\n0039|✻ Baked for 9s · done 16:58\n0040|\n0041|❯ Write the numbers 1 to 5, one per line.\n0042|\n0043|* Noodling…\n");
    expect(waitHit(/· done \d/i, screen07, sent)).toBe(false);
    // and when the new turn ends, it counts
    expect(waitHit(/· done \d/i, `${screen07}1\n2\n3\n4\n5\n✻ Baked for 2s · done 16:59\n`, sent)).toBe(true);
  });
  it("a message Claude Code wrapped on its screen is still found", () => {
    const msg = "Run `sleep 30` with the Bash tool (not in the background), then reply 'finished'.";
    const screen = screenBody("0010|❯ Run `sleep 30` with the Bash tool (not in the background), then\n0011|  reply 'finished'.\n0012|● Bash(sleep 30)\n");
    expect(afterLastSent(screen, msg)).toBe("\n● Bash(sleep 30)\n");
    expect(waitHit(/sleep 30/i, screen, [msg])).toBe(true);
  });
  it("a long bubble drawn folded is found by its first words", () => {
    const msg = "one two three four five six seven eight nine ten eleven twelve";
    expect(afterLastSent("one two three four five six seven eight … show more\nreply", msg)).toBe(" … show more\nreply");
  });
  it("anchors on the last plain message, not a slash command (its dialog draws no bubble)", () => {
    expect(anchorOf(["hello there", "/sandbox"])).toBe("hello there");
    expect(anchorOf(["/plugin"])).toBe(null);
    // nothing sent yet, or only a command: the whole text (the command itself taken out)
    expect(waitScope("Sandbox commands, with auto-allow", ["/sandbox"])).toBe("Sandbox commands, with auto-allow");
    expect(waitHit(/sandbox/i, "/sandbox", ["/sandbox"])).toBe(false);
    expect(waitScope("anything", [])).toBe("anything");
    expect(waitScope("not drawn yet", ["Say hi in one word."])).toBe(null);
  });
  it("keeps the line anchors of a catalogue regex working after the cut", () => {
    const msg = "Reply with exactly FIRST-OK and nothing else.";
    expect(waitHit(/(^|\n)FIRST-OK\s*(\n|$)/i, `${msg}\n16:00\n`, [msg])).toBe(false);
    expect(waitHit(/(^|\n)FIRST-OK\s*(\n|$)/i, `${msg}\n16:00\nFIRST-OK\n`, [msg])).toBe(true);
  });
  it("builds a whitespace- and backtick-tolerant pattern", () => {
    const re = sentPattern("a `b` c.");
    expect("a b\n c.".match(re)?.[0]).toBe("a b\n c.");
    expect(sentPattern("   ")).toBe(null);
  });
});

describe("B855 (4): the transcript sampler", () => {
  it("reads an element in the page in the UI driver's answer shape", () => {
    const el = { textContent: "  rows  ", scrollTop: 10.4, scrollHeight: 900, clientHeight: 300, getBoundingClientRect: () => ({ x: 1, y: 2, width: 3, height: 4 }) };
    expect(queryInPage("#t", { querySelector: () => el })).toEqual({ ok: true, text: "rows", rect: { x: 1, y: 2, w: 3, h: 4 }, scrollTop: 10.4, scrollHeight: 900, clientHeight: 300 });
    expect(queryInPage("#t", { querySelector: () => null })).toEqual({ ok: false, error: "NOT_FOUND: #t" });
    expect(queryInPage("(", { querySelector: () => { throw new Error("bad"); } }).ok).toBe(false);
  });
  it("runs standalone in a page (Playwright sends its source alone)", () => {
    const fn = new Function(`return (${queryInPage.toString()})`)();
    expect(fn("x", { querySelector: () => null }).ok).toBe(false);
  });
  it("fails a sampler that recorded nothing (C54: 0 changes in 25 s, passed)", () => {
    expect(sampleVerdict([], { reads: 0, misses: 400, sel: "$t" })).toMatch(/never read \(400 misses\)/);
    expect(sampleVerdict([], { reads: 3, misses: 0, sel: "$t" })).toMatch(/recorded no row/);
    expect(sampleVerdict([[0, 1]], { reads: 1, misses: 0, sel: "$t" })).toBe(null);
  });
});

describe("B855 (5): the trust case's folder", () => {
  const cfg = {
    projects: {
      "C:/": { hasTrustDialogAccepted: true },
      "C:/mock/audit/scratch": { hasTrustDialogAccepted: true },
      "D:/work": { hasTrustDialogAccepted: false },
      "/mock/proj": { hasTrustDialogAccepted: true },
    },
  };
  it("finds the trusted parent that covers a folder (12.12: the scratch was trusted)", () => {
    expect(trustedAncestor("C:\\mock\\audit\\scratch\\qa-run-1\\C41", cfg, { win: true })).toBe("C:/mock/audit/scratch");
    expect(trustedAncestor("c:\\mock\\Temp\\qa-fresh-1-C41", cfg, { win: true })).toBe("C:/");
  });
  it("finds none for a folder outside every trusted tree", () => {
    expect(trustedAncestor("D:\\work\\qa-fresh-1-C41", cfg, { win: true })).toBe(null);
    expect(trustedAncestor("E:\\qa\\qa-fresh-1-C41", cfg, { win: true })).toBe(null);
    expect(trustedAncestor("/mock/project-b", cfg, { win: false })).toBe(null);
    expect(trustedAncestor("/mock/proj/sub", cfg, { win: false })).toBe("/mock/proj");
    expect(trustedAncestor("/x", null)).toBe(null);
  });
  it("C41 asks for a fresh folder and leaves the question to the launcher", () => {
    const cat = JSON.parse(readFileSync(new URL("../docs/qa/b250/CATALOG.json", import.meta.url), "utf8"));
    const c41 = cat.find((c) => c.id === "C41");
    expect(c41).toMatchObject({ fresh_folder: true, leave_trust: true });
    expect(c41.steps.some((s) => s.ui)).toBe(false);
  });
});
