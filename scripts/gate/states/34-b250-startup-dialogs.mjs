// Gate states: B250 (QA run against Claude Code 2.1.303) - Claude Code's start-up dialogs.
// A3: the folder-trust card carries Claude Code's warning that the folder's .claude/settings.json
// pre-approves tool permissions, and its options read once in Claude Code's words.
// B2: the new-project-MCP-server question gets a card (it had none: the pane looked started).
// M1: the "not started after 30 s" notice stays out while such a card is up, and names the MCP
// screen when it shows. Screens are the QA run's fixtures (mock folder); rule rows cut so they fit
// the hidden terminal. Both platforms, both themes, the light one in a narrow pane.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const screen = (file) =>
  readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", file), "utf8")
    .split("\n---\n")[1].replace(/\n$/, "").split("\n")
    .map((l) => (/^[─]{20,}/.test(l) ? l.slice(0, 80) : l));
const TRUST = screen("trust-dialog-preapproved-2.1.303.txt");
const MCP = screen("mcp-server-dialog-2.1.303.txt");
const SCOPE = screen("subagent-clear-confirm-2.1.332.txt");

/** A fresh session parked on `rows`, with the backend's 30 s notice already in. */
const parkedOn = (rows, notice = true) => async (p) => {
  await spawnAndStream([], sid)(p);
  if (notice) {
    const line = JSON.stringify({ type: "system", subtype: "not_ready_warning", session_id: sid });
    await p.evaluate(([s2, l]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: l }), [sid, line]);
  }
  if (rows) {
    for (let k = 0; k < 3; k++) {
      await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      await settle(p, 700);
    }
    await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
  }
  await settle(p, 500);
};

const paneText = (p) => p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`250-a3-trust-preapproved-${platform}-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await parkedOn(TRUST)(p);
      await mustSee(p, "[data-testid='pty-auq-warning']", "the pre-approved permissions warning");
      const items = (await p.locator("[data-testid='pty-auq-warning-items']").innerText()).trim();
      if (items !== "Bash(sleep:*), Bash(seq:*), and Bash(node:*)") throw new Error(`b250-a3: the warning lists "${items}"`);
      const warn = await p.locator("[data-testid='pty-auq-warning']").innerText();
      if (!/These will apply without asking/.test(warn)) throw new Error("b250-a3: the warning lost 'These will apply without asking'");
      const options = await p.locator("[data-testid='pty-auq-option'] .words").allInnerTexts();
      console.log(`    b250-a3 options: ${JSON.stringify(options)}`);
      if (options.length !== 2 || !/^No, continue without these permissions/.test(options[0].trim()) || !/^Yes, I trust this folder/.test(options[1].trim())) {
        throw new Error(`b250-a3: the options read ${JSON.stringify(options)}`);
      }
      if (/has not started this session/.test(await paneText(p))) throw new Error("b250-m1: the 30 s notice shows above the trust card");
    },
  });

  await step(`250-b2-mcp-server-card-${platform}-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await parkedOn(MCP)(p);
      await mustSee(p, "[data-testid='pty-auq-card']", "the MCP server card");
      const card = await p.locator("[data-testid='pty-auq-card']").first().innerText();
      if (!/New MCP server found in this project: everything/.test(card)) throw new Error("b250-b2: the card does not name the server");
      // B585 (24a): Claude Code's title first and unprefixed, the explanation under it at full width.
      if (/Claude Code asks:/.test(card) || card.indexOf("New MCP server found") > card.indexOf("MCP servers may execute code")) throw new Error(`b585-24a: the title is not first: ${card}`);
      const options = (await p.locator("[data-testid='pty-auq-option'] .words").allInnerTexts()).map((o) => o.replace(/\s*\d+\s*$/, "").trim());
      console.log(`    b250-b2 options: ${JSON.stringify(options)}`);
      const want = ["Use this MCP server", "Use this and all future MCP servers in this project", "Continue without using this MCP server"];
      if (JSON.stringify(options) !== JSON.stringify(want)) throw new Error(`b250-b2: the options read ${JSON.stringify(options)}`);
      if (/has not started this session/.test(await paneText(p))) throw new Error("b250-m1: the 30 s notice shows above the MCP card");
    },
  });

  // E1 (run task 55, captured live on 2.1.332): /clear typed in a subagent's view asks above the
  // composer with unnumbered rows - a card titled with Claude Code's question, Yes listed first,
  // the caret on "No, cancel" (read, never moved).
  await step(`e1-subagent-clear-confirm-${platform}-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await parkedOn(SCOPE, false)(p);
      await mustSee(p, "[data-testid='pty-auq-card']", "the scope question's card");
      const card = await p.locator("[data-testid='pty-auq-card']").first().innerText();
      if (!/\/clear acts on the main conversation, not this agent/.test(card)) throw new Error(`e1: the card does not carry the question: ${card}`);
      if (/Chat about this/.test(card)) throw new Error("e1: an AskUserQuestion exit row on Claude Code's own confirm");
      const options = (await p.locator("[data-testid='pty-auq-option'] .words").allInnerTexts()).map((o) => o.replace(/\s*\d+\s*$/, "").trim());
      console.log(`    e1 options: ${JSON.stringify(options)}`);
      if (JSON.stringify(options) !== JSON.stringify(["Run /clear on the main conversation", "No, cancel"])) throw new Error(`e1: the options read ${JSON.stringify(options)}`);
    },
  });
}

// M1: with no card on screen the notice shows, names the MCP screen and points at a card first.
await step("250-m1-not-started-notice-win-dark", {
  theme: "dark",
  platform: "win",
  width: 1440,
  drive: async (p) => {
    await parkedOn(null)(p);
    const txt = await paneText(p);
    // B847: the notice comes after 3 s for a first-run screen, so its head names no time
    if (!/has not started this session yet./.test(txt)) throw new Error("b250-m1: the notice is missing with no card up");
    if (!/a new MCP server in this project/.test(txt)) throw new Error("b250-m1: the notice does not name the MCP screen");
  },
});
