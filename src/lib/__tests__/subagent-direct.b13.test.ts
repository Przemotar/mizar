// B13 - a message typed in a subagent's view goes to that subagent, through Claude Code's own view.
//
// The fake TUI below does what CC 2.1.284 was MEASURED to do (live Haiku session, 2026-09-29, see
// lib/subagent-direct.ts); its frames are the captured ones, trimmed of the conversation above.

import { describe, it, expect } from "vitest";
import { parseAgentsStrip } from "@/lib/pty-agents";
import {
  deliverToSubagent,
  driveSettled,
  withSessionDrive,
  findTargetRow,
  subagentComposerType,
  KEY_DOWN,
  KEY_ENTER,
  KEY_UP,
  KEY_ESC,
  type DirectIo,
} from "@/lib/subagent-direct";

const RULE = "─".repeat(60);
const TAIL = "14s · ↓ 27.5k tokens";

interface Row {
  type: string;
  activity: string;
}

type Focus = "composer" | "pill" | "list";

// The measured 2.1.284 focus model (see lib/subagent-direct.ts): composer → footer item (when a
// background shell exists) → agents list; Enter on a row switches the view and KEEPS the caret; Esc
// from the list hands the keyboard back to the composer; a paste is dropped unless it can land in
// a composer; Enter from a footer item opens its details dialog.
class FakeTui {
  view = 0; // 0 = main, n = rows[n - 1]
  focus: Focus = "composer";
  caret = 0;
  composer = "";
  delivered: { to: number; text: string }[] = [];
  keys: string[] = [];
  ignoreEnter = false;
  dialog = false;
  /** B218: Claude Code 2.1.302 hides `← for agents` 10 s after the session opens (measured: gone at 13 s,
   *  and not back while a subagent runs); `false` draws that footer. */
  hint = true;
  constructor(public rows: Row[], public pill = true) {}

  lines(): string[] {
    const out: string[] = this.delivered.filter((d) => d.to === this.view).map((d) => `❯ ${d.text}`);
    out.push(RULE);
    if (this.view === 0) out.push(this.composer ? `❯ ${this.composer}` : "❯ ");
    else out.push(this.composer ? `❯ ${this.composer}` : `❯ Message @${this.rows[this.view - 1]!.type}…`);
    out.push(RULE);
    out.push("  ctx: 18% | haiku-4-5-20251001");
    if (this.dialog) out.push("  ← to go back · Esc/Enter/Space to close · x to stop");
    const shell = this.pill ? " · 1 shell" : "";
    if (this.focus === "list") out.push(this.caret === 0 ? "  ↑/↓ to select" : "  Enter to view · x to stop");
    else if (this.focus === "pill") out.push(`  ⏵⏵ bypass permissions on${shell}`);
    else out.push(`  ⏵⏵ bypass permissions on${shell}${this.composer || !this.hint ? "" : " · ← for agents"}`);
    const mark = (i: number) => (this.focus === "list" && this.caret === i ? "❯ " : "  ");
    out.push(`${mark(0)}${this.view === 0 ? "●" : "◯"} main`);
    this.rows.forEach((r, i) =>
      out.push(`${mark(i + 1)}${this.view === i + 1 ? "●" : "◯"} ${r.type}  ${r.activity}          ${TAIL}`),
    );
    return out;
  }

  press(k: string) {
    this.keys.push(k);
    if (k === KEY_DOWN) {
      // measured: the list is entered with the caret on `main`, whichever view is on screen
      if (this.focus === "list") this.caret = Math.min(this.caret + 1, this.rows.length);
      else if (this.focus === "composer" && this.pill) this.focus = "pill";
      else {
        this.focus = "list";
        this.caret = 0;
      }
    } else if (k === KEY_UP) {
      if (this.focus === "list" && this.caret > 0) this.caret -= 1;
      else if (this.focus === "list") this.focus = this.pill ? "pill" : "composer";
      else this.focus = "composer";
    } else if (k === KEY_ENTER) {
      if (this.focus === "list" && !this.ignoreEnter) this.view = this.caret;
      else if (this.focus === "pill") this.dialog = true;
      else if (this.focus === "composer" && this.composer) {
        this.delivered.push({ to: this.view, text: this.composer });
        this.composer = "";
      }
    } else if (k === KEY_ESC) {
      if (this.focus !== "list") throw new Error("Esc reached the composer: mid-turn this interrupts");
      this.focus = "composer";
    }
  }

  /** what the launcher's submit does: a paste, then Enter */
  submit(text: string) {
    if (this.focus === "composer" || (this.focus === "list" && this.view !== 0)) this.composer = text;
    this.press(KEY_ENTER);
    this.keys.pop(); // the submit's own Enter is not one of the drive's keys
  }

  io(): DirectIo {
    return {
      read: () => {
        const lines = this.lines();
        return { lines, dimRows: lines.map(() => false) };
      },
      keys: async (k) => this.press(k),
      submit: async (t) => this.submit(t),
      wait: async () => {},
    };
  }
}

const TWO: Row[] = [
  { type: "general-purpose", activity: "Sleep then report last message" },
  { type: "Explore", activity: "Find the report dialog" },
];

describe("B13 subagent-direct: the measured route", () => {
  it("the message lands in the subagent, and the TUI is back on main with the prompt free", async () => {
    const tui = new FakeTui(TWO);
    const r = await deliverToSubagent(tui.io(), { title: "Find the report dialog", agentType: "Explore" }, "hello there");
    expect(r).toEqual({ ok: true });
    expect(tui.delivered).toEqual([{ to: 2, text: "hello there" }]);
    expect(tui.view).toBe(0);
    expect(tui.focus).toBe("composer");
    expect(tui.dialog).toBe(false);
    // ↓ (footer item) ↓ (list, caret on main) ↓ ↓ (caret to row 2) Enter (its view) Esc (its
    // composer) | submit | ↓ ↓ (list, caret on main) Enter (main) Esc (main's composer)
    expect(tui.keys).toEqual([
      KEY_DOWN, KEY_DOWN, KEY_DOWN, KEY_DOWN, KEY_ENTER, KEY_ESC,
      KEY_DOWN, KEY_DOWN, KEY_ENTER, KEY_ESC,
    ]);
    expect(tui.keys).not.toContain("\x1b[D"); // never the ← fleet view (s846)
  });

  it("B218: with the footer hint gone (2.1.302, after 10 s) the message still lands, and the TUI is back on main", async () => {
    for (const pill of [true, false]) {
      const tui = new FakeTui(TWO, pill);
      tui.hint = false;
      const r = await deliverToSubagent(tui.io(), { title: "Find the report dialog", agentType: "Explore" }, "hello there");
      expect(r).toEqual({ ok: true });
      expect(tui.delivered).toEqual([{ to: 2, text: "hello there" }]);
      expect(tui.view).toBe(0);
      expect(tui.focus).toBe("composer");
      expect(tui.dialog).toBe(false);
      expect(tui.keys).not.toContain("[D");
    }
  });

  it("with no background shell the list is one ↓ away, and the route still ends on main", async () => {
    const tui = new FakeTui(TWO, false);
    const r = await deliverToSubagent(tui.io(), { title: "Sleep then report last message" }, "hi");
    expect(r).toEqual({ ok: true });
    expect(tui.delivered).toEqual([{ to: 1, text: "hi" }]);
    expect([tui.view, tui.focus]).toEqual([0, "composer"]);
  });

  it("a description CC cut short still finds its row", async () => {
    const tui = new FakeTui([{ type: "general-purpose", activity: "Sleep then report…" }]);
    const r = await deliverToSubagent(tui.io(), { title: "Sleep then report last message" }, "x");
    expect(r.ok).toBe(true);
    expect(tui.delivered[0]!.to).toBe(1);
  });
});

describe("B13 subagent-direct: anything unexpected presses nothing, or walks back", () => {
  it("two rows that read the same: no key at all, the caller relays", async () => {
    const tui = new FakeTui([TWO[0]!, TWO[0]!]);
    const r = await deliverToSubagent(tui.io(), { title: TWO[0]!.activity, agentType: "general-purpose" }, "x");
    expect(r).toMatchObject({ ok: false, delivered: false });
    expect(tui.keys).toEqual([]);
  });

  it("text already in Claude Code's input line: no key at all", async () => {
    const tui = new FakeTui(TWO);
    tui.composer = "half a sentence";
    const r = await deliverToSubagent(tui.io(), { title: TWO[1]!.activity }, "x");
    expect(r.ok).toBe(false);
    expect(tui.keys).toEqual([]);
  });

  it("the subagent's view does not open: nothing is sent, the list lets go of the keyboard", async () => {
    const tui = new FakeTui(TWO);
    tui.ignoreEnter = true;
    const r = await deliverToSubagent(tui.io(), { title: TWO[1]!.activity }, "x");
    expect(r).toMatchObject({ ok: false, delivered: false });
    expect(tui.delivered).toEqual([]);
    expect(tui.view).toBe(0);
    expect(tui.focus).toBe("composer");
  });

  it("no pane holds the screen: nothing is pressed", async () => {
    const r = await deliverToSubagent(
      { read: () => null, keys: async () => { throw new Error("pressed"); }, submit: async () => {}, wait: async () => {} },
      { title: "x" },
      "x",
    );
    expect(r.ok).toBe(false);
  });
});

describe("B13 the captured frames", () => {
  // Verbatim rows from the 2.1.284 probe (right-hand figures shortened).
  it("the list with the keyboard: caret on main, then on the subagent; the viewed row is ●", () => {
    const onMain = parseAgentsStrip([
      "  ↑/↓ to select",
      "❯ ● main",
      `  ◯ general-purpose  Sleep then report last message          ${TAIL}`,
    ]);
    expect(onMain?.caret).toBe(0);
    const onSub = parseAgentsStrip([
      "  Enter to view · x to stop",
      "  ● main",
      `❯ ◯ general-purpose  Sleep then report last message          ${TAIL}`,
    ]);
    expect(onSub?.caret).toBe(1);
    expect(onSub && findTargetRow(onSub, { title: "Sleep then report last message" })).toBe(0);
    const plain = parseAgentsStrip(["  ● main", `  ◯ general-purpose  Sleep then report last message   ${TAIL}`]);
    expect(plain?.caret).toBeUndefined();
  });

  it("the subagent view's composer names its type", () => {
    expect(subagentComposerType(["❯ Message @general-purpose…"])).toBe("general-purpose");
    expect(subagentComposerType(["❯ Try \"fix lint errors\""])).toBeNull();
  });
});

describe("R32 / R08 (review 2026-09-29): failures and overlapping sends", () => {
  it("R32: a key write that rejects mid-drive walks back to main and reports, instead of throwing", async () => {
    const tui = new FakeTui(TWO);
    const io = tui.io();
    let n = 0;
    const keys = io.keys;
    io.keys = async (k) => {
      n += 1;
      if (n === 3) throw new Error("unknown session");
      return keys(k);
    };
    const r = await deliverToSubagent(io, { title: TWO[1]!.activity }, "x");
    expect(r).toMatchObject({ ok: false, delivered: false });
    expect(r.ok ? "" : r.reason).toContain("a key write failed");
    expect(tui.delivered).toEqual([]);
    expect([tui.view, tui.focus]).toEqual([0, "composer"]);
  });

  it("R08: driveSettled waits for the drive that holds the session's keyboard", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const drive = withSessionDrive("s1", () => gate.then(() => "done"));
    const order: string[] = [];
    const waiter = driveSettled("s1").then(() => order.push("settled"));
    await Promise.resolve();
    order.push("still driving");
    release();
    await drive;
    await waiter;
    expect(order).toEqual(["still driving", "settled"]);
    // and with nothing running it resolves at once
    await driveSettled("s1");
  });
});
