// Gate state: B391 (report 2026-10-27-1042: an accidental Esc stopped the turn; the maintainer's pick 2026-11-01,
// variant 1 "Ask first", docs/redesign/b391/SPEC.md). A turn runs (Claude Code's spinner on the
// screen); Esc in the composer opens the card over the prompt box and sends nothing; a second Esc
// stops the turn ("Interrupt sent"). B621: in the stopping runs a message absorbed into the turn and
// never answered comes back into the box, its bubble noting it. Dark Windows wide (full window), light Mac narrow (a 590-px-ish
// pane: the card must stay inside it).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const RULE = "─".repeat(120);
const spinner = (s) => ["⏺ Bash(pnpm gate --only 392-reveal)", "", `✻ Levitating… (${s}s · ↓ 3.1k tokens · esc to interrupt)`, "", RULE, "❯ ", RULE, "  ⏵⏵ manual mode on · esc to interrupt"];
const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const STEER = "Also check the drawer states at the narrow width";
const interrupted = (p) => p.evaluate(() => /Interrupt sent/.test(document.querySelector("[data-testid='transcript']")?.innerText ?? ""));

for (const [theme, platform, width, second] of [
  ["dark", "win", 1440, false],
  ["light", "mac", 700, false],
  ["dark", "win", 1440, true],
  ["light", "mac", 700, true],
]) {
  await step(`391-esc-confirm-${second ? "second-esc-stops" : "asks"}-${theme}-${width}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      for (const s of [1, 2, 3]) {
        await screen(p, spinner(s));
        await settle(p, 250);
      }
      await mustSee(p, "[data-testid='spinner-presence']", "the running turn");
      // B621: a message he sent mid-turn went into it (absorbed at a pause) and nothing answered it yet
      if (second) {
        await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: s2, text, attachmentPaths: [], msgId: "b621-steer", midTurn: true },
        })), [sid, STEER]);
        await settle(p, 200);
        for (const ev of [{ type: "queue-operation", operation: "enqueue", content: STEER }, { type: "queue-operation", operation: "remove", content: STEER, reason: "absorbed_mid_turn" }]) {
          await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
        }
        await settle(p, 300);
        await mustSee(p, "[data-testid='inserted-mid-turn-note']", "setup: the message went into the turn");
      }
      await p.locator("[data-testid='composer']").first().click({ force: true });
      await p.keyboard.press("Escape");
      await settle(p, 300);
      await mustSee(p, "[data-testid='esc-confirm']", "the confirm card");
      if (await interrupted(p)) throw new Error("b391: the first Esc interrupted the turn");
      const box = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='esc-confirm']").getBoundingClientRect();
        const pane = document.querySelector(".lc-pane").getBoundingClientRect();
        return { inside: c.left >= pane.left - 1 && c.right <= pane.right + 1 && c.top >= pane.top - 1, w: Math.round(c.width) };
      });
      console.log(`    b391 ${theme} ${width}: ${JSON.stringify(box)}`);
      if (!box.inside) throw new Error(`b391: the card leaves the pane (${JSON.stringify(box)})`);
      if (!second) return;
      await p.keyboard.press("Escape");
      await settle(p, 500);
      if (await p.locator("[data-testid='esc-confirm']").count()) throw new Error("b391: the card stayed after the second Esc");
      if (!(await interrupted(p))) throw new Error("b391: the second Esc did not stop the turn");
      // B621: the turn ends with the model never having read it - it comes back into the box, and its
      // bubble says so
      await screen(p, ["", RULE, "❯ ", RULE, "  ⏵⏵ manual mode on"]);
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } })]);
      let back = "";
      for (let i = 0; i < 40 && back !== STEER; i++) {
        await settle(p, 250);
        back = await p.evaluate(() => document.querySelector("[data-testid='composer']")?.value ?? "");
      }
      if (back !== STEER) throw new Error(`b621: the unread message is not back in the box (box: "${back}")`);
      await mustSee(p, "[data-testid='inserted-mid-turn-note'][data-unread='1']", "the not-read-before-you-stopped-it note");
    },
  });
}
