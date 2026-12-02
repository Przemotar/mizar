// Gate state B763 (his report 1.12: answering a question card "also blinked oddly"): the answer of a
// one-question card recorded frame by frame (scripts/gate/frames.mjs). Claude Code redraws its screen
// at once (the menu gone, its "User answered" row, the spinner), and writes the turn's records - the
// message before the question, the question and its answer - to the transcript about a second later
// (MEASURED: a paused turn flushes its assistant record only with the answer, T1771). The message
// above the card must stay on screen through that second: from the answer until the transcript's
// records are drawn, every frame shows it (B54 draws it above the card from the screen), and the card,
// once gone, does not come back.
import { step, spawnAndStream, settle } from "../harness.mjs";
import { sid } from "../fixtures.mjs";
import { bareFrames, framesSummary, startFrames, stopFrames } from "../frames.mjs";

const RULE = "─".repeat(40);
// two rows: a one-row message above a question is read as the question's own header (by design)
const MESSAGE = "I need one detail before I write the plan.";
const MESSAGE_2 = "The plan differs a lot between the two fruits.";
const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] };
const ASK = "Ask me which fruit, then write a plan for it.";
// Claude Code 2.1.295's one-question card (fixture auq-single-2.1.295) under the paused turn's message.
const QUESTION = [
  `❯ ${ASK}`,
  "",
  `⏺ ${MESSAGE}`,
  `  ${MESSAGE_2}`,
  "",
  RULE,
  " ☐ Fruit ",
  "  ",
  "Which fruit?",
  "",
  "❯ 1. Apple",
  "     red",
  "  2. Pear",
  "     green",
  "  3. Type something.",
  RULE,
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
];
const ANSWERED = [
  `❯ ${ASK}`,
  "",
  `⏺ ${MESSAGE}`,
  `  ${MESSAGE_2}`,
  "",
  "⏺ User answered Claude's questions:",
  "  ⎿  · Which fruit? → Apple",
  "",
  "✻ Thinking… (2s · esc to interrupt)",
  "",
  RULE,
  "❯ ",
  RULE,
];
const screen = (rows) => "\x1b[2J\x1b[H" + rows.join("\r\n");
const RECORDS = [
  { type: "assistant", message: { id: "msg_b763", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: `${MESSAGE}\n${MESSAGE_2}` }] } },
  { type: "assistant", message: { id: "msg_b763", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_b763", name: "AskUserQuestion", input: { questions: [{ question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "Apple", description: "red" }, { label: "Pear", description: "green" }] }] } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b763", content: 'User has answered your questions: "Which fruit?"="Apple". You can now continue with the user\'s answers in mind.' }] } },
].map((r) => JSON.stringify(r));

await step("89-b763-answer-frames-dark", {
  theme: "dark",
  width: 1400,
  drive: async (p) => {
    await spawnAndStream([init, { type: "user", origin: { kind: "human" }, message: { role: "user", content: ASK } }], sid)(p);
    for (let k = 0; k < 3; k++) {
      await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, screen(QUESTION)]);
      await settle(p, 700);
    }
    await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 });
    await startFrames(p, {
      probe: { card: "[data-testid='pty-auq-card']", message: `text:${MESSAGE.slice(0, 40)}`, answered: "text:Which fruit?" },
      ms: 3500,
    });
    // the answer as Claude Code takes it: its screen first, its records ~0.9 s later
    await settle(p, 200);
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, screen(ANSWERED)]);
    await settle(p, 900);
    await p.evaluate(([s2, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }); }, [sid, RECORDS]);
    await settle(p, 2600);
    const frames = await stopFrames(p);
    // the sequence, consecutive equal frames folded, for the log
    const seq = [];
    for (const f of frames) {
      const k = `${f.card ? "card" : "-"}/${f.message ? "msg" : "-"}`;
      if (seq[seq.length - 1]?.k !== k) seq.push({ k, t: f.t });
    }
    console.log(`    b763 answer: ${seq.map((s) => `+${s.t} ${s.k}`).join(" → ")}`);
    const landed = (f) => !f.card && f.message && f.t > 1200;
    const bad = bareFrames(frames, { from: (f) => f.card, until: landed, ok: (f) => f.message });
    console.log(`    b763 answer: ${framesSummary(frames, bad)}`);
    if (!frames.some((f) => f.card) || !frames.some((f) => !f.card)) throw new Error("b763: the card never showed or never left");
    if (bad.length) throw new Error(`b763: ${bad.length} frame(s) without the message above the card after the answer, first at +${bad[0].t} ms`);
    // the blink he saw (measured before the fix: card, gone, the card AGAIN for the frames until the
    // answer's record landed, gone): once the answer took the card away, it stays away
    const left = frames.findIndex((f, i) => i > 0 && frames[i - 1].card && !f.card);
    const back = left < 0 ? -1 : frames.findIndex((f, i) => i > left && f.card);
    if (back >= 0) throw new Error(`b763: the answered card came back at +${frames[back].t} ms`);
  },
});
