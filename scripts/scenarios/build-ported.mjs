#!/usr/bin/env node
// B626: the scenarios built from measured shapes rather than recorded whole (provenance `ported` or
// `derived`), written as src/lib/scenarios/<name>.scenario.jsonl. A screen here is the rows Claude Code
// drew (cleared and redrawn as one frame of bytes); a transcript record is in Claude Code's own shape.
// After a change here: `node scripts/scenarios/build-ported.mjs`, then
// `SCENARIOS_WRITE=1 cargo test --lib b626_scenarios` fills in what the PTY tail sends for each record.
// Mock words only (the identity check reads these files).
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/lib/scenarios");
mkdirSync(OUT, { recursive: true });

const RULE = "─".repeat(80);
const chrome = (input = "") => [RULE, `❯ ${input}`, RULE, "  ⏵⏵ manual mode on (shift+tab to cycle) · esc to interrupt"];
const frame = (rows) => Buffer.from("\x1b[2J\x1b[H" + rows.join("\r\n"), "utf8").toString("base64");
const at = (ms) => new Date(Date.UTC(2026, 10, 26, 9, 0, 0) + ms).toISOString();
let n = 0;
const user = (t, text) => ({ t, transcript: { type: "user", uuid: `u-${++n}`, timestamp: at(t), message: { role: "user", content: text } } });
const reply = (t, id, text) => ({ t, transcript: { type: "assistant", uuid: `a-${++n}`, timestamp: at(t), message: { id, role: "assistant", content: [{ type: "text", text }] } } });
const turnEnd = (t, ms) => ({ t, transcript: { type: "system", subtype: "turn_duration", durationMs: ms, uuid: `s-${++n}`, timestamp: at(t) } });

function write(header, events) {
  const lines = [header, ...events].map((l) => JSON.stringify(l));
  writeFileSync(join(OUT, `${header.scenario}.scenario.jsonl`), lines.join("\n") + "\n");
}

// B604 (his word 2026-11-23): an earlier turn's echo and reply on screen while his new turn runs.
write(
  {
    scenario: "b604-earlier-turn-on-screen",
    for: ["B604"],
    provenance: { cc: "2.1.330", kind: "ported", source: "the screens of use-live-reply.b604 (his session, 2026-11-23)", note: "a short pane: the earlier turn's echo is the only opener on screen" },
    cols: 80,
    rows: 12,
  },
  [
    user(0, "Give me the steps"),
    reply(800, "msg_b604_1", "Here are the steps for the parent panel."),
    turnEnd(900, 3000),
    { t: 5000, send: "The icon does not work either" },
    user(5050, "The icon does not work either"),
    { t: 5100, pty: frame(["❯ Give me the steps", "", "● Here are the steps for the parent panel, in", "  three parts.", "", "✻ Zesting… (3s)", ...chrome()]) },
    { t: 5200, check: { label: "an earlier turn's echo and reply on screen: nothing mirrored", turn: "running", mirrored: null, screenHas: ["❯ Give me the steps"] } },
    { t: 6000, pty: frame(["❯ The icon does not work either", "", "● Let me check what blocks the taps first:", "", "✻ Zesting… (4s)", ...chrome()]) },
    { t: 6100, check: { label: "the current message's echo: its reply mirrored", mirrored: "Let me check what blocks the taps first:" } },
  ],
);

// B602 (reports 2026-11-23-1630/-1631/-1634): a view scrolled up (fullscreen renderer) is not the live reply.
write(
  {
    scenario: "b602-scrolled-view",
    for: ["B602"],
    provenance: { cc: "2.1.330", kind: "ported", source: "the screen measured on 2.1.330 with the fullscreen renderer (pty-reply.b602)", note: "a wheel turn scrolled Claude Code's own view; its pill says so. With no spinner on the scrolled view the pane's screen reader calls the turn over (O0068), which also hides a reverted B602 fix here; pty-reply.b602 holds the fix line itself" },
    cols: 110,
    rows: 14,
  },
  [
    user(0, "Write exactly six numbered lines, each a short fact about horses. No tools."),
    reply(900, "msg_b602_1", "1. Horses can sleep both standing up and lying down.\n2. A horse's gestation period is about 11 months."),
    turnEnd(1000, 3000),
    { t: 5000, send: "Write exactly six numbered lines, each a short fact about cats. No tools." },
    user(5050, "Write exactly six numbered lines, each a short fact about cats. No tools."),
    // the turn runs: its spinner at the bottom, before the wheel turn scrolls the view up
    { t: 5150, pty: frame(["❯ Write exactly six numbered lines, each a short fact about cats. No tools.", "", "✻ Churning… (1s)", ...chrome()]) },
    { t: 5200, check: { label: "the turn runs", turn: "running" } },
    // the wheel turn scrolled the view; the second measured form of the pill ("N new messages"), the
    // earlier turn's done row off this view
    {
      t: 5300,
      pty: frame([
        "❯ Write exactly six numbered lines, each a short fact about cats. No tools.",
        "",
        "● 1. Cats have a third eyelid, called the haw, that helps protect the eye.",
        "  2. A group of cats is called a clowder.",
        "  3. Cats sleep for twelve to sixteen hours a day 3 new messages (ctrl+End) ↓",
        ...chrome(),
      ]),
    },
    // (a scrolled view shows no spinner, and the screen reader then calls the running turn over: found by
    // this replay, O0068)
    { t: 5400, check: { label: "the view scrolled up, its pill on screen: nothing mirrored", mirrored: null, screenHas: ["3 new messages (ctrl+End)"] } },
    {
      t: 6000,
      pty: frame([
        "❯ Write exactly six numbered lines, each a short fact about cats. No tools.",
        "",
        "● 1. Cats have a third eyelid, called the haw, that helps protect the eye.",
        "",
        "✻ Churning… (2s)",
        ...chrome(),
      ]),
    },
    { t: 6100, check: { label: "back at the bottom: the reply mirrored", mirrored: "1. Cats have a third eyelid, called the haw, that helps protect the eye." } },
  ],
);

// B600 (report 2026-11-22-2241): a message with a picture sent 1 s before the turn's end (its Stop
// hooks) lost its Enter and stayed in Claude Code's input line; once the turn is over it gets the one Enter.
write(
  {
    scenario: "b600-send-at-turn-end",
    for: ["B600"],
    provenance: { cc: "2.1.330", kind: "derived", source: "his report 2026-11-22-2241 (log + transcript timeline)", note: "the send lands 1 s before turn_duration; Claude Code never queues it (no enqueue record); its input line keeps [Image #2]<words>" },
    cols: 100,
    rows: 12,
  },
  [
    user(0, "Fix the save so it keeps the last slot"),
    reply(1500, "msg_b600_1", "Looking at the save code now."),
    { t: 4000, send: "Something here came apart badly", midTurn: true },
    { t: 4100, pty: frame(["❯ Fix the save so it keeps the last slot", "", "● Looking at the save code now.", "", "✻ Running stop hooks… (8s)", ...chrome("[Image #2]Something here came apart badly")]) },
    { t: 4200, check: { label: "mid-turn, sent a moment ago: not stranded yet", turn: "running", stranded: "none", screenHas: ["[Image #2]Something here came apart badly"] } },
    turnEnd(5000, 9000),
    { t: 5100, pty: frame(["❯ Fix the save so it keeps the last slot", "", "● Looking at the save code now.", "", "✻ Worked for 9s", ...chrome("[Image #2]Something here came apart badly")]) },
    { t: 5200, check: { label: "the turn is over and the send sits in the input line, never queued: one Enter", turn: "idle", stranded: "enter" } },
  ],
);
console.log("scenarios written to", OUT);
