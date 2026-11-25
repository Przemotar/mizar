// Gate states: B375 and B376 (2026-10-23 / 24, two agents' mails on his behalf).
// B375: an MCP tool's permission prompt carries the server's description of the tool under
// "About the <name> Tool:"; the card drew it in the reason's red-railed block and he read it as an
// error. It is neutral text now, with Claude Code's grey rail; the red reason block stays out.
// B376: a Stop hook's block read "Stop blocked this tool call: [object Object]" (the reason sits one
// level down for Stop). The line shows the reason and says the hook kept the turn going.
// B374 (owner report 2026-10-26): the wakeup chip read "18:39 missed" while a long turn ran (his
// messages went into it, so no turn started after the fire time). Claude Code runs it once the turn
// ends: the chip reads "due", neutral, next to "working" in a narrow header.
// Dark Mac wide, light Windows narrow (~760).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const RULE = "─".repeat(80);
const MCP_PROMPT = [
  "● mail - Ask (MCP)(to: \"beta\", question: \"Is the build green?\")",
  "",
  RULE,
  " Tool use",
  "",
  "   mail - Ask (MCP)(to: \"beta\", question: \"Is the build green?\")",
  "   Ask another agent a question and wait for its answer.",
  "",
  " About the mail - Ask Tool:",
  " │ Sends a question to another agent's live session and returns its reply. Use it when",
  " │ the answer is needed now; a mail waits for the next session.",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for mail - Ask commands in /mock/projects/alpha",
  "   3. No, and tell Claude what to do differently (esc)",
  "",
  " Esc to cancel · Tab to amend",
];

const STOP_BLOCK = {
  type: "attachment",
  attachment: {
    type: "hook_blocking_error",
    hookName: "Stop",
    hookEvent: "Stop",
    toolUseID: "b376-stop",
    blockingError: {
      blockingError: "Run: 0 of 2 worker slots are working and T0002 is ready. Dispatch it now, or record why it waits.",
      command: "python3 /opt/hooks/stop-guard.py",
    },
  },
};

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  await step(`68-b375-mcp-about-neutral-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + MCP_PROMPT.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-about']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-about']", "the tool's description");
      if (await p.locator("[data-testid='pty-auq-reason']").count()) {
        const t = await p.locator("[data-testid='pty-auq-reason']").innerText();
        throw new Error(`b375: the description is drawn as a reason: "${t.slice(0, 80)}"`);
      }
      const rail = await p.locator("[data-testid='pty-auq-about']").evaluate((n) => getComputedStyle(n).borderLeftColor);
      const m = rail.match(/\d+/g)?.map(Number) ?? [];
      if (m.length >= 3 && m[0] > 150 && m[0] > m[1] + 60) throw new Error(`b375: the description's rail is red (${rail})`);
    },
  });
  await step(`68-b376-stop-hook-block-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), STOP_BLOCK], sid)(p);
      await mustSeeText(p, "Stop hook kept the turn going: Run: 0 of 2 worker slots", "the Stop hook's reason");
      const body = await p.locator("body").innerText();
      if (body.includes("[object Object]")) throw new Error("b376: '[object Object]' is on screen");
      await settle(p, 200);
    },
  });
}

const SPIN = (n) => [
  "⏺ Bash(npm test)",
  "",
  `✻ Catapulting… (${n}s · ↓ 1.2k tokens · esc to interrupt)`,
  "",
  RULE,
  "❯ ",
  RULE,
];
const WAKEUP = `window.__mockWakeup = { tool_use_id: "toolu_b374", state: "pending", scheduled_at_ms: Date.now() - 40 * 60000, fire_at_ms: Date.now() - 20 * 60000, reason: "Check the run in twenty minutes.", prompt: "Check the run and report.", last_model_call_ms: Date.now() - 30000 };`;

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  await step(`68-b374-wakeup-due-in-turn-${theme}`, {
    theme,
    platform,
    width,
    extraInit: WAKEUP,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 2), sid)(p);
      for (let k = 0; k < 6; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + SPIN(30 + k).join("\r\n")]);
        await settle(p, 400);
      }
      await p.waitForSelector("[data-testid='wakeup-chip']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='wakeup-chip']", "the wakeup chip");
      const status = await p.locator("[data-testid='wakeup-chip']").getAttribute("data-status");
      const text = await p.locator("[data-testid='wakeup-chip']").innerText();
      if (status !== "due" || !text.includes("· due")) throw new Error(`b374: the chip reads "${text}" (${status}) during a turn`);
    },
  });
}
