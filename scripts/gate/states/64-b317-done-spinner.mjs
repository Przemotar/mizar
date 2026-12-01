// Gate state: B317 (Mac QA run, Claude Code 2.1.309, cases C01 / C04 / C43). Claude Code drew its
// done line ("✻ Baked for 3s · done 3:34 PM", footer "? for shortcuts") and sat idle, while the pane
// kept a spinner on its own clock and random verb ("Billowing… (6s · esc to interrupt)") and
// "working" in the header for 2-5 s. Claude Code writes the turn's last transcript records (the
// closing reply, `turn_duration`) seconds after it repaints, so the pane went on reading the turn
// as open. The sequence here: a send, a moving spinner on the screen, the tool call, the idle
// screen with the done line, the closing reply 300 ms later, the `result` 2.5 s later. Within
// 500 ms of the done line: no spinner row and no "working"; after the `result`: one done line and
// one turn-end attention event. Review M1 / re-check: with two messages queued in the tray, the
// screen end drains nothing while A's `result` is owed (A's reply and done line would land below
// B); A's late `result` drains ONE into turn B, and B runs on (its spinner, "working", no second
// turn-end, no second drain), A's reply and done line above B's bubble. Dark Mac wide, light
// Windows narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const M = "claude-haiku-5-5";
const RULE = "─".repeat(120);
const REPLY = "I ran echo qa > note-a.txt. It finished with no output and no errors.";
const spinner = (s) => [
  "⏺ Bash(echo qa > note-a.txt)",
  "",
  `✻ Catapulting… (${s}s · ↓ 88 tokens · esc to interrupt)`,
  "",
  RULE,
  "❯ ",
  RULE,
  "  ⏸ manual mode on · esc to interrupt",
];
const IDLE = [
  "⏺ Bash(echo qa > note-a.txt)",
  "  ⎿  (No output)",
  "",
  `⏺ ${REPLY}`,
  "",
  "✻ Baked for 3s · done 3:34 PM",
  "",
  "",
  "                                                                                     ◐ medium · /effort",
  RULE,
  "❯ ",
  RULE,
  "  ⏸ manual mode on · ? for shortcuts",
];
const TOOL = [
  { type: "assistant", message: { id: "q1", role: "assistant", model: M, content: [{ type: "tool_use", id: "qt1", name: "Bash", input: { command: "echo qa > note-a.txt" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "qt1", content: "" }] } },
];
const LATE_REPLY = { type: "assistant", message: { id: "q2", role: "assistant", model: M, content: [{ type: "text", text: REPLY }] } };
const RESULT = { type: "result", result: "done", total_cost_usd: 0, duration_ms: 3000, session_id: sid, usage: { input_tokens: 900, output_tokens: 88 } };

const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const stream = (p, ev) =>
  p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
const read = (p) =>
  p.evaluate(() => ({
    // a row still fading out (`data-leaving`, 120 ms) is gone
    spinner: document.querySelectorAll("[data-testid='spinner-presence']:not([data-leaving])").length,
    signal: document.querySelector("[data-testid='pane-signal']")?.getAttribute("data-kind") ?? null,
    // the pane's done line: `✻ Forged for 3s · ↑900 ↓88 · done 15:34`
    doneLines: (document.querySelector("[data-testid='transcript']")?.innerText ?? "").split("\n").filter((l) => /^✻ .*· done \d/.test(l.trim())).length,
    turnDone: (window.__b317TurnDone ?? 0),
  }));

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  await step(`317-done-line-ends-spinner-${theme}`, {
    theme,
    platform,
    width,
    // B629: a turn end is announced after its grace (the shortest Settings offers, 2 s)
    extraInit: `window.localStorage.setItem("cl-attention-v2", JSON.stringify({ soundPolicy: "always", desktop: true, muted: false, graceMs: 2000 }));`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.evaluate(() => {
        window.__b317TurnDone = 0;
        window.addEventListener("lc-attention", (e) => {
          if (e.detail?.event === "turn_done") window.__b317TurnDone += 1;
        });
      });
      const doneBefore = (await read(p)).doneLines;
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "Run exactly this shell command with the Bash tool and nothing else: echo qa > note-a.txt" } })), sid);
      for (const s of [1, 2, 3]) {
        await screen(p, spinner(s));
        await settle(p, 350);
      }
      for (const ev of TOOL) await stream(p, ev);
      await settle(p, 300);
      const during = await read(p);
      console.log(`    b317 ${theme} during: ${JSON.stringify(during)}`);
      if (during.spinner !== 1) throw new Error(`b317: no spinner row while Claude Code works (${JSON.stringify(during)})`);
      if (during.signal !== "working") throw new Error(`b317: the header does not say working mid-turn (${during.signal})`);
      // Claude Code is idle: its done line, the composer, "? for shortcuts"; the transcript lags.
      await screen(p, IDLE);
      await p.waitForTimeout(300);
      await stream(p, LATE_REPLY);
      await p.waitForTimeout(200);
      const idle = await read(p);
      console.log(`    b317 ${theme} 500 ms after the done line: ${JSON.stringify(idle)}`);
      if (idle.spinner !== 0) throw new Error(`b317: a spinner row is still drawn 500 ms after Claude Code's done line (${JSON.stringify(idle)})`);
      // the header re-renders on the store change (the screen frame settles in two polls, ~200 ms)
      if (idle.signal === "working") throw new Error(`b317: the header still says working 500 ms after Claude Code's done line (${JSON.stringify(idle)})`);
      await p.waitForTimeout(2000);
      await stream(p, RESULT);
      await settle(p, 700);
      await p.waitForTimeout(2300); // B629: the turn end's grace
      const after = await read(p);
      console.log(`    b317 ${theme} after the result: ${JSON.stringify(after)}`);
      if (after.spinner !== 0 || after.signal === "working") throw new Error(`b317: the result re-opened the turn (${JSON.stringify(after)})`);
      if (after.doneLines !== doneBefore + 1) throw new Error(`b317: expected one new done line, got ${after.doneLines - doneBefore}`);
      if (after.turnDone !== 1) throw new Error(`b317: the turn end was announced ${after.turnDone} times (one expected)`);
    },
  });
}

// --- review M1: the screen end drains the tray; A's late result must not end B -------------------
const busy = (p) => p.evaluate((s2) => window.__mockEmit("claude-pty-activity:" + s2, {}), sid);
const queueOne = async (p, text) => {
  await busy(p);
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Alt+Enter"); // "Send after this turn": the launcher's queue
  await settle(p, 250);
};
const NEXT = "Now run the unit tests of the queue store";
const B_RUNS = (s) => [
  ...IDLE.slice(0, 6),
  "",
  `❯ ${NEXT}`,
  "",
  `✻ Pondering… (${s}s · ↓ 12 tokens · esc to interrupt)`,
  "",
  RULE,
  "❯ ",
  RULE,
  "  ⏸ manual mode on · esc to interrupt",
];

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  await step(`317-late-result-keeps-next-turn-${theme}`, {
    theme,
    platform,
    width,
    // B629: the grace A's end is held for (the shortest Settings offers)
    extraInit: `window.localStorage.setItem("cl-attention-v2", JSON.stringify({ soundPolicy: "always", desktop: true, muted: false, graceMs: 2000 }));`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.evaluate(() => {
        window.__b317TurnDone = 0;
        window.__b317Sends = [];
        window.addEventListener("lc-attention", (e) => {
          if (e.detail?.event === "turn_done") window.__b317TurnDone += 1;
        });
        window.addEventListener("lc-local-user-msg", (e) => window.__b317Sends.push(e.detail?.text ?? ""));
      });
      const doneBefore = (await read(p)).doneLines;
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "Run exactly this shell command with the Bash tool and nothing else: echo qa > note-a.txt" } })), sid);
      for (const s of [1, 2, 3]) {
        await screen(p, spinner(s));
        await settle(p, 350);
      }
      for (const ev of TOOL) await stream(p, ev);
      await queueOne(p, NEXT);
      await queueOne(p, "Then the tray's gate state");
      await screen(p, spinner(4));
      await settle(p, 300);
      const sendsBefore = (await p.evaluate(() => window.__b317Sends.length));
      const drained = () => p.evaluate((n) => window.__b317Sends.slice(n), sendsBefore);
      // A ends on the screen; the pane reads ready, but A's result is owed: no drain yet
      await screen(p, IDLE);
      await p.waitForTimeout(700);
      const early = await drained();
      if (early.length !== 0) throw new Error(`b317: the tray drained before A's result landed: ${JSON.stringify(early)}`);
      // A's late records: its closing reply, then its `result` - then the tray drains B
      await stream(p, LATE_REPLY);
      await p.waitForTimeout(300);
      await stream(p, RESULT);
      await p.waitForTimeout(500);
      for (const s of [1, 2, 3, 4]) {
        await screen(p, B_RUNS(s));
        await p.waitForTimeout(350);
      }
      await settle(p, 400);
      const order = await p.evaluate(([reply, next]) => {
        const tr = document.querySelector("[data-testid='transcript']");
        const deepest = (test) => [...(tr?.querySelectorAll("*") ?? [])].filter((el) => test(el.textContent ?? "") && ![...el.children].some((c) => test(c.textContent ?? ""))).pop();
        const top = (el) => (el ? Math.round(el.getBoundingClientRect().top) : null);
        return {
          reply: top(deepest((t) => t.includes(reply))),
          doneA: top(deepest((t) => /for 3s/.test(t) && /· done \d/.test(t))),
          bubbleB: top(deepest((t) => t.includes(next))),
        };
      }, [REPLY, NEXT]);
      const g = { ...(await read(p)), drained: await drained(), order };
      console.log(`    b317 ${theme} B after A's late result: ${JSON.stringify(g)}`);
      if (g.drained.length !== 1 || g.drained[0] !== NEXT) throw new Error(`b317: expected one drained message (B), got ${JSON.stringify(g.drained)}`);
      if (g.spinner !== 1) throw new Error(`b317: A's late result took B's spinner (${JSON.stringify(g)})`);
      if (g.signal !== "working") throw new Error(`b317: A's late result ended B in the header (${g.signal})`);
      // B629 (his pick 2026-11-24, variant 2): A's end is held for the grace, and the tray's B starts
      // inside it - the session went on, so A's end is not a notification (it was announced once
      // before the grace existed)
      await p.waitForTimeout(2300);
      g.turnDone = (await read(p)).turnDone;
      if (g.turnDone !== 0) throw new Error(`b317: A's end was announced ${g.turnDone} times though B started inside its grace`);
      if (g.doneLines !== doneBefore + 1) throw new Error(`b317: expected A's done line, got ${g.doneLines - doneBefore} new`);
      const o = g.order;
      if (o.reply === null || o.doneA === null || o.bubbleB === null) throw new Error(`b317: a row is missing: ${JSON.stringify(o)}`);
      if (!(o.reply < o.bubbleB && o.doneA < o.bubbleB)) throw new Error(`b317: A's reply / done line is not above B's bubble: ${JSON.stringify(o)}`);
    },
  });
}
