// Gate states: B250 A5 / A8 / A14 / A18 / A19 (QA run on Claude Code 2.1.303, cases C06 / C08 /
// C09 / C11 / C17) - question and permission cards and their records.
//
// A5: Claude's message the transcript already shows is not drawn a second time from the screen.
// A8: the review step of a two-question form lists its answers, ticks every tab, and the caret's row
//     is the only one that looks chosen (a hovered row is a lighter step).
// A14: a question left through "Chat about this" is a neutral record, not an error; B585 (21): one
//     sentence ("Left the question to chat"), no chip or details saying it again.
// A18: a multi-select question sends with "Submit", Claude Code's word.
// A19: a Bash prompt with no `Tab to amend` offers none; the composer names no keys (the card does).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const RULE = "─".repeat(80);
const DASH = "╌".repeat(80);
const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["AskUserQuestion", "Bash", "Agent"], mcp_servers: [], plugins: [] };

const showScreen = async (p, rows) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 700);
  }
};

// C09: the review step of a two-question form, as Claude Code draws it. B585 (2): the 2.1.329 shape
// (no "Ready to submit", the input rule carries the session's name).
const REVIEW = [
  "❯ Ask me two questions: size and shape.",
  "",
  RULE,
  "←  ☒ Size  ☒ Shape  ✔ Submit  →",
  "",
  "Review your answers",
  "",
  " ● Which size?",
  "   → Large",
  " ● Which shape?",
  "   → Square",
  "",
  "❯ 1. Submit answers",
  "  2. Cancel",
  "",
  `${"─".repeat(60)} size-shape-questions ─`,
];

// C08: a multi-select question.
const MULTI = [
  "❯ Ask me which colours, pick any.",
  "",
  RULE,
  " ☐ Colours  ✔ Submit  →",
  "",
  "Which colours do you like?",
  "",
  "❯ 1. [ ] Red",
  "  2. [ ] Green",
  "  3. [ ] Blue",
  "  4. [ ] Type something",
  "     Submit",
  RULE,
  "  5. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
];

// C06: Claude's message, then a subagent's Bash permission prompt (2.1.303: `Esc to cancel · ctrl+x
// ctrl+k twice ...`, no Tab to amend). Rows wrapped to the hidden terminal's width.
const MESSAGE_A = "I started two general-purpose subagents in parallel. One runs echo one > one.txt and the";
const MESSAGE_B = "other runs echo two > two.txt. They're still running, and I'll report back when both finish.";
const C06 = [
  "❯ Start two general-purpose subagents in parallel.",
  "",
  "● 2 background agents launched (↓ to manage)",
  "   ├ Write one.txt",
  "   └ Write two.txt",
  "",
  `● ${MESSAGE_A}`,
  `  ${MESSAGE_B}`,
  "",
  "✻ Waiting for 2 background agents to finish",
  "",
  RULE,
  " Bash command · from the general-purpose agent                         1 of 2",
  " Write one to one.txt",
  DASH,
  " echo one > one.txt",
  DASH,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and always allow access to /mock/alpha from this project",
  "   3. No",
  "",
  " Esc to cancel · ctrl+x ctrl+k twice to stop background agents",
];

const BASH = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-bash-2.1.303.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n")
  .map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`250-a8-review-card-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([init], sid)(p);
      await showScreen(p, REVIEW);
      await p.waitForSelector("[data-testid='pty-auq-review']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-review']", "the review step's answers");
      const review = await p.locator("[data-testid='pty-auq-review']").innerText();
      if (!/Which size\?[\s\S]*Large[\s\S]*Which shape\?[\s\S]*Square/.test(review)) throw new Error(`b250-a8: the answers are not listed: ${review}`);
      const tabs = await p.evaluate(() => [...document.querySelectorAll("[data-testid='pty-auq-tabs'] > span")].map((t) => `${t.textContent}:${t.getAttribute("data-answered")}:${t.getAttribute("data-current")}`));
      if (tabs.join(" ") !== "Size:1:0 Shape:1:0 Submit:0:1") throw new Error(`b250-a8: tabs ${tabs.join(" ")}`);
      // B585 (2): the card says what the screen says - its title, the answers once, two options.
      const card = await p.locator("[data-testid='pty-auq-card']").innerText();
      const title = await p.locator("[data-testid='pty-auq-title']").innerText();
      const labels = await p.evaluate(() => [...document.querySelectorAll("[data-testid='pty-auq-option']")].map((e) => e.textContent).join("|"));
      // B585 (13) / B236 F8: Submit answers is the card's one neutral-primary commit, Cancel a quiet
      // button beside it, no honey in the pane.
      const commit = await p.evaluate(() => {
        const s = document.createElement("span");
        s.style.color = "var(--fg-primary)";
        document.querySelector("[data-testid='pty-auq-card']")?.appendChild(s);
        const primary = getComputedStyle(s).color;
        s.remove();
        return [...document.querySelectorAll("[data-testid='pty-auq-card'] .lc-ask-btn")].map((b) => ({ text: b.textContent, bg: getComputedStyle(b).backgroundColor, img: getComputedStyle(b).backgroundImage, primary }));
      });
      const neutral = commit.filter((c) => c.bg === c.primary && c.img === "none").map((c) => c.text);
      if (neutral.join("|") !== "Submit answers" || commit.some((c) => /gradient/.test(c.img))) throw new Error(`b585-13: the commit buttons: ${JSON.stringify(commit)}`);
      if (title !== "Review your answers") throw new Error(`b585-2: the title reads ${title}`);
      if (labels !== "Submit answers|Cancel") throw new Error(`b585-2: the options are ${labels}`);
      if (card.split("Which shape?").length !== 2 || /size-shape-questions|─/.test(card)) throw new Error(`b585-2: the card repeats or carries a rule: ${card}`);
      // The pointer rests on "Cancel"; the caret row (Submit answers) stays the one that reads chosen.
      const other = p.locator("[data-testid='pty-auq-option'][data-live='0']").first();
      await other.hover();
      await settle(p, 250);
      const bg = await p.evaluate(() => {
        const live = document.querySelector("[data-testid='pty-auq-option'][data-live='1']");
        const ex = document.querySelector("[data-testid='pty-auq-option'][data-live='0']");
        return { live: live && getComputedStyle(live).backgroundColor, exit: ex && getComputedStyle(ex).backgroundColor };
      });
      console.log(`    a8 ${platform}: ${JSON.stringify(bg)}`);
      if (!bg.live || bg.live === bg.exit) throw new Error(`b250-a8: the hovered row looks like the caret row: ${JSON.stringify(bg)}`);
    },
  });

  // A5: the transcript already holds the message; the screen's copy is not drawn again.
  await step(`250-a5-pending-in-transcript-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([
        init,
        { type: "user", message: { role: "user", content: "Start two general-purpose subagents in parallel." } },
        { type: "assistant", message: { id: "msg_a5", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: `${MESSAGE_A} ${MESSAGE_B}`.replace(/echo (one|two) > \1\.txt/g, "`$&`") }] } },
        { type: "result", result: "done", total_cost_usd: 0, duration_ms: 4000, session_id: sid },
      ], sid)(p);
      await showScreen(p, C06);
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card']", "the permission card");
      const n = await p.evaluate(() => (document.querySelector(".lc-pane")?.textContent ?? "").split("I started two general-purpose subagents").length - 1);
      if (n !== 1) throw new Error(`b250-a5: the message is drawn ${n} times`);
      if ((await p.locator("[data-testid='pty-auq-pending-row']").count()) > 0) throw new Error("b250-a5: the screen's copy is drawn above the card");
    },
  });
}

// A14: "Chat about this" left the question - a neutral record.
for (const [theme, width] of [["dark", 1440], ["light", 640]]) {
  await step(`250-a14-chat-declined-record-${theme}`, {
    width, height: 900, theme,
    drive: async (p) => {
      await spawnAndStream([
        init,
        // B585 (21): a typed prompt carries Claude Code's human origin (without it the row read as a
        // "command expansion", which a real typed prompt never is).
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Ask me which tools, pick any, then wait for my answer." } },
        { type: "assistant", message: { id: "msg_a14", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_a14", name: "AskUserQuestion", input: { questions: [{ question: "Which tools?", header: "Tools", multiSelect: true, options: [{ label: "Hammer", description: "" }, { label: "Saw", description: "" }, { label: "Drill", description: "" }] }] } }] } },
        { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_a14", is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\nThe user wants to clarify these questions." }] } },
        { type: "assistant", message: { id: "msg_a14b", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "What would you like to clarify about \"Which tools?\" (Hammer, Saw, Drill)? I can change the options before asking again." }] } },
        { type: "result", result: "done", total_cost_usd: 0, duration_ms: 3000, session_id: sid },
      ], sid)(p);
      await mustSee(p, "[data-testid='auq-chat-about-this']", "the chat-left record");
      const pane = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (!/Left the question to chat/.test(pane)) throw new Error("b250-a14: the record does not say the question was left to chat");
      if (/let's talk about it|no answer|· click/.test(pane)) throw new Error("b250-a14: the old wording is back");
      // B585 (21): one sentence - no "moved to chat" chip, no "Show details", no command-expansion label.
      if (/moved to chat|Show details/.test(pane) || /command expansion/i.test(pane)) throw new Error(`b585-21: the record repeats itself or carries a label: ${pane}`);
      if (pane.split("Left the question to chat").length !== 2) throw new Error("b585-21: the sentence is not there exactly once");
      const dot = await p.evaluate(() => {
        const rec = document.querySelector("[data-testid='auq-chat-about-this']")?.closest("div:has([data-testid='tool-header'])");
        const d = rec?.querySelector("[data-testid='tool-header'] span");
        return d ? d.getAttribute("style") ?? "" : "";
      });
      if (/lc-error/.test(dot)) throw new Error("b250-a14: the record's dot is the error red");
    },
  });
}

// A18: a multi-select question sends with Submit.
await step("250-a18-multiselect-submit-dark", {
  width: 1440, height: 900, theme: "dark",
  drive: async (p) => {
    await spawnAndStream([init], sid)(p);
    await showScreen(p, MULTI);
    await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
    await mustSee(p, "[data-testid='pty-auq-card']", "the multi-select card");
    const foot = await p.locator("[data-testid='pty-auq-card'] .lc-ask-foot").innerText();
    if (!/\bSubmit\b/.test(foot) || /Confirm/.test(foot)) throw new Error(`b250-a18: the foot reads ${foot}`);
  },
});

// A19: the 2.1.303 Bash prompt (no Tab to amend): the card's key line offers none; the composer
// says where to answer and names no keys.
for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`250-a19-bash-permission-footer-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([init], sid)(p);
      await showScreen(p, BASH);
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card']", "the permission card");
      const keys = await p.locator("[data-testid='pty-auq-card']").innerText();
      if (/Tab to amend/.test(keys)) throw new Error(`b250-a19: the card offers Tab to amend: ${keys}`);
      const hint = await p.locator("[data-testid='question-lock-hint']").first().textContent({ timeout: 2000 }).catch(() => "");
      if (/↑↓|Enter|Esc/.test(hint ?? "")) throw new Error(`b250-a19: the composer repeats the keys: ${hint}`);
    },
  });
}
