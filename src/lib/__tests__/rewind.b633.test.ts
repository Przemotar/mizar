// E20 / B633 (his pick 2026-11-24, variant 1): Rewind to here drives Claude Code's own /rewind. The
// key plan is checked against a stand-in for its screens, drawn in the shapes measured on 2.1.332
// (list, confirm, the option set with and without file changes); mock words only.
import { describe, it, expect } from "vitest";
import {
  driveRewind,
  parseRewindConfirm,
  parseRewindList,
  rewindLoss,
  sameWordsAfter,
  showsMessage,
  type RewindChoice,
  type RewindIo,
} from "@/lib/rewind";
import type { RenderedMessage } from "@/lib/claude-session";

const LIST_SCREEN = [
  "✻ Cooked for 1s · done 19:02",
  "────────────────",
  "  Rewind",
  "",
  "  Restore the code and/or conversation to the point before…",
  "",
  "    Use the Write tool to create a.txt containing exactly: one. Then reply with the single word ok.",
  "    a.txt +1",
  "",
  "  ❯ Use the Write tool to create b.txt containing exactly: two. Then reply with the single word ok.",
  "    b.txt +1",
  "",
  "    Reply with the single word three.",
  "    No code changes",
  "",
  "    (current)",
  "",
  "  Enter to continue · Esc to cancel",
];

const CONFIRM_SCREEN = [
  "  Rewind",
  "",
  "  Restore to the point before you sent this message:",
  "",
  "  │ Reply with the single word ok. This sentence is only here to make the",
  "  │ message long enough to wrap in the list. This sentence is only…",
  "  │ (19s ago)",
  "",
  "  The conversation goes back to before this message.",
  "  The code will be restored -1 in b.txt.",
  "",
  "  ❯ 1. Restore code and conversation",
  "    2. Restore conversation",
  "    3. Restore code",
  "    4. Summarize from here: add context (optional)",
  "    5. Summarize up to here",
  "    6. Never mind",
];

describe("E20 / B633: reading Claude Code's /rewind screens (2.1.332 shapes)", () => {
  it("reads the list: one entry per message, the caret, (current) last", () => {
    const l = parseRewindList(LIST_SCREEN)!;
    expect(l.map((e) => e.text)).toEqual([
      "Use the Write tool to create a.txt containing exactly: one. Then reply with the single word ok.",
      "Use the Write tool to create b.txt containing exactly: two. Then reply with the single word ok.",
      "Reply with the single word three.",
      "(current)",
    ]);
    expect(l.map((e) => e.selected)).toEqual([false, true, false, false]);
    expect(l[1]!.detail).toBe("b.txt +1");
    expect(l[3]!.current).toBe(true);
    expect(parseRewindList(CONFIRM_SCREEN)).toBeNull();
  });

  it("reads the confirm screen: the quote without its age, the rows by label", () => {
    const c = parseRewindConfirm(CONFIRM_SCREEN)!;
    expect(c.quote).toMatch(/^Reply with the single word ok\. This sentence .* only…$/);
    expect(c.options.map((o) => o.label)).toEqual([
      "Restore code and conversation", "Restore conversation", "Restore code", "Summarize from here", "Summarize up to here", "Never mind",
    ]);
    expect(c.options[0]!.selected).toBe(true);
    expect(parseRewindConfirm(LIST_SCREEN)).toBeNull();
  });

  it("knows his message in a line Claude Code cut short, never a different one", () => {
    expect(showsMessage("First line of a two line message.…", "First line of a two line message.\nSecond line: reply two.")).toBe(true);
    expect(showsMessage("Reply with the single word ok. This sentence is only here to make the…", "Reply with the single word ok. This sentence is only here to make the message long")).toBe(true);
    expect(showsMessage("Reply with the single word three.", "Reply with the single word thre")).toBe(false);
    expect(showsMessage("Fix…", "Fix the login page")).toBe(false); // too short a cut to tell
  });
});

// ---------------------------------------------------------------- the drive, against a stand-in TUI
interface Fake {
  io: RewindIo;
  keys: string[];
  state: () => string;
  input: () => string;
}

/** Claude Code's rewind as measured: the list (↑ moves, Enter opens), the confirm (↑↓ move, Enter
 *  acts, Esc back to the list), Esc in the list closes it, a conversation restore puts the words in
 *  the input line. `withCode[i]` = file changes after message i (the option set depends on it). */
function fakeTui(messages: string[], withCode: boolean[], opts: { ignoreUp?: boolean } = {}): Fake {
  let screen: "main" | "list" | "confirm" = "main";
  let caret = messages.length; // (current)
  let opt = 0;
  let input = "";
  const keys: string[] = [];
  const optionsFor = (i: number) =>
    withCode[i]
      ? ["Restore code and conversation", "Restore conversation", "Restore code", "Summarize from here", "Summarize up to here", "Never mind"]
      : ["Restore conversation", "Summarize from here", "Summarize up to here", "Never mind"];
  const lines = (): string[] => {
    if (screen === "list") {
      const out = ["  Rewind", "", "  Restore the code and/or conversation to the point before…", ""];
      messages.forEach((m, i) => out.push(`${caret === i ? "  ❯ " : "    "}${m.split("\n")[0]}${m.includes("\n") ? "…" : ""}`, `    ${withCode[i] ? "x.txt +1" : "No code changes"}`, ""));
      out.push(`${caret === messages.length ? "  ❯ " : "    "}(current)`, "", "  Enter to continue · Esc to cancel");
      return out;
    }
    if (screen === "confirm") {
      return [
        "  Rewind", "", "  Restore to the point before you sent this message:", "",
        `  │ ${messages[caret]!.replace(/\n/g, " ")}`, "  │ (5s ago)", "",
        ...optionsFor(caret).map((o, i) => `${opt === i ? "  ❯ " : "    "}${i + 1}. ${o}`),
      ];
    }
    return ["────────────────", `❯ ${input}`, "────────────────", "  ctx: 5%"];
  };
  const io: RewindIo = {
    read: () => ({ lines: lines(), dimRows: lines().map(() => false) }),
    command: async (text) => {
      keys.push(`cmd:${text}`);
      if (text === "/rewind") {
        screen = "list";
        caret = messages.length;
      }
    },
    keys: async (k) => {
      keys.push(k === "\x1b[A" ? "Up" : k === "\x1b[B" ? "Down" : k === "\r" ? "Enter" : k === "\x1b" ? "Esc" : k);
      if (screen === "list") {
        if (k === "\x1b[A" && !opts.ignoreUp) caret = Math.max(0, caret - 1);
        else if (k === "\r" && caret < messages.length) {
          screen = "confirm";
          opt = 0;
        } else if (k === "\x1b") screen = "main";
      } else if (screen === "confirm") {
        const o = optionsFor(caret);
        if (k === "\x1b[A") opt = Math.max(0, opt - 1);
        else if (k === "\x1b[B") opt = Math.min(o.length - 1, opt + 1);
        else if (k === "\x1b") screen = "list";
        else if (k === "\r") {
          screen = "main";
          if (/conversation/.test(o[opt]!)) input = messages[caret]!;
        }
      }
    },
    wait: async () => {},
  };
  return { io, keys, state: () => screen, input: () => input };
}

const MSGS = [
  "Add a --dry-run flag to the sync command.",
  "Tests for it too, in the existing sync.test.ts",
  "Rename the flag to --plan\nand print a table of the changes",
  "Update the README section for --plan",
];
const CODE = [true, true, true, true];

describe("E20 / B633: the rewind key plan", () => {
  const run = (target: string, choice: RewindChoice, sameAfter = 0, msgs = MSGS, code = CODE, o = {}) => {
    const f = fakeTui(msgs, code, o);
    return driveRewind(f.io, { words: target, sameAfter }, choice).then((r) => ({ r, f }));
  };

  it("walks up to his message, opens it and takes Both; his words come back for the composer", async () => {
    const { r, f } = await run(MSGS[1]!, "both");
    expect(r).toEqual({ ok: true, back: MSGS[1] });
    expect(f.keys).toEqual(["cmd:/rewind", "Up", "Up", "Up", "Enter", "Enter"]);
    expect(f.state()).toBe("main");
  });

  it("chooses a row by its label: Code is the third row, Conversation the second", async () => {
    const code = await run(MSGS[2]!, "code");
    expect(code.r).toEqual({ ok: true, back: null });
    expect(code.f.keys).toEqual(["cmd:/rewind", "Up", "Up", "Enter", "Down", "Down", "Enter"]);
    const conv = await run(MSGS[3]!, "conversation");
    expect(conv.f.keys).toEqual(["cmd:/rewind", "Up", "Enter", "Down", "Enter"]);
    expect(conv.r).toEqual({ ok: true, back: MSGS[3] });
  });

  it("a message with no file changes after it: Conversation is the first row, Code is refused and Claude Code is left as it was", async () => {
    const conv = await run("Reply with three.", "conversation", 0, ["Reply with three."], [false]);
    expect(conv.f.keys).toEqual(["cmd:/rewind", "Up", "Enter", "Enter"]);
    const code = await run("Reply with three.", "code", 0, ["Reply with three."], [false]);
    expect(code.r.ok).toBe(false);
    expect(code.f.keys.slice(-2)).toEqual(["Esc", "Esc"]);
    expect(code.f.state()).toBe("main");
    expect(code.f.keys.filter((k) => k === "Enter")).toHaveLength(1); // the message opened, nothing restored
  });

  it("the same words sent twice: the earlier one is the second match from the end", async () => {
    const msgs = ["ok go", "Something else", "ok go"];
    const { f } = await run("ok go", "conversation", 1, msgs, [false, false, false]);
    expect(f.keys.slice(0, 4)).toEqual(["cmd:/rewind", "Up", "Up", "Up"]);
  });

  it("a message the list does not hold: the top is reached, Claude Code is walked out with Esc, nothing is restored", async () => {
    const { r, f } = await run("Never sent this", "both");
    expect(r).toEqual({ ok: false, reason: "This message is not in Claude Code's rewind list." });
    expect(f.keys).not.toContain("Enter");
    expect(f.state()).toBe("main");
  });

  it("a caret that does not move ends the drive the same way", async () => {
    const { r, f } = await run(MSGS[0]!, "both", 0, MSGS, CODE, { ignoreUp: true });
    expect(r.ok).toBe(false);
    expect(f.keys).toEqual(["cmd:/rewind", "Up", "Esc"]);
  });
});

describe("E20 / B633: what the card says is lost", () => {
  const m = (id: string, role: "user" | "assistant", blocks: RenderedMessage["contentBlocks"]): RenderedMessage => ({ id, role, contentBlocks: blocks, timestamp: 0, finalized: true });
  const tool = (toolName: string, input: Record<string, unknown>) => ({ type: "tool_use" as const, toolUseId: toolName + JSON.stringify(input), toolName, input });
  const msgs: RenderedMessage[] = [
    m("u1", "user", [{ type: "text", text: "first" }]),
    m("a1", "assistant", [tool("Edit", { file_path: "/mock/alpha/src/cli.ts" })]),
    m("u2", "user", [{ type: "text", text: "second" }]),
    m("a2", "assistant", [tool("Write", { file_path: "/mock/alpha/src/format.ts" }), tool("Edit", { file_path: "/mock/alpha/src/cli.ts" })]),
    { ...m("x", "user", [{ type: "text", text: "<system-reminder>x</system-reminder>" }]), originLabel: "injected context" },
    m("u3", "user", [{ type: "text", text: "second" }]),
    m("a3", "assistant", [tool("Bash", { command: "rm src/format.ts" }), { type: "text", text: "done" }]),
  ];

  it("counts his turns, the file changes and the shell commands from that message on", () => {
    expect(rewindLoss(msgs, 2)).toEqual({ turns: 2, edits: 2, files: ["/mock/alpha/src/format.ts", "/mock/alpha/src/cli.ts"], shells: ["rm src/format.ts"] });
    expect(rewindLoss(msgs, 5)).toEqual({ turns: 1, edits: 0, files: [], shells: ["rm src/format.ts"] });
  });

  it("counts the later messages with the same words", () => {
    expect(sameWordsAfter(msgs, 2)).toBe(1);
    expect(sameWordsAfter(msgs, 5)).toBe(0);
  });
});
