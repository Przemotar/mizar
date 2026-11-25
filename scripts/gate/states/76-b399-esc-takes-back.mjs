// Gate state: B399 (owner 2026-11-01: "when a message I sent still waits and I press Esc, it should
// cancel that message and put it back into the input box, not interrupt the session"). A turn runs;
// a message waits in the launcher's queue ("Send after this turn"); Esc pressed in the conversation
// (not in the box) puts the message back into the box - no "Interrupt this turn?" card, no
// interrupt. A second Esc, with nothing waiting any more, asks (B391). Dark Windows wide, light Mac
// narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const RULE = "─".repeat(120);
const spinner = (s) => ["⏺ Bash(pnpm test)", "", `✻ Levitating… (${s}s · ↓ 3.1k tokens · esc to interrupt)`, "", RULE, "❯ ", RULE, "  ⏵⏵ manual mode on · esc to interrupt"];
const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const NEXT = "Then run the gate for the drawer states";

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 700]]) {
  await step(`399-esc-takes-back-${theme}-${width}`, {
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
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill(NEXT);
      await p.keyboard.press("Alt+Enter"); // "Send after this turn": the launcher's queue
      await settle(p, 300);
      const queued = await p.evaluate(() => document.querySelectorAll("[data-testid='queued-chip-edit']").length);
      if (queued < 1) throw new Error("b399: the message did not wait in the queue");
      // Esc in the conversation, not in the box
      await p.locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 } });
      await p.keyboard.press("Escape");
      await settle(p, 300);
      const after = await p.evaluate(() => ({
        box: document.querySelector("[data-testid='composer']")?.value ?? "",
        card: Boolean(document.querySelector("[data-testid='esc-confirm']")),
        chips: document.querySelectorAll("[data-testid='queued-chip-edit']").length,
        interrupted: /Interrupt sent/.test(document.querySelector("[data-testid='transcript']")?.innerText ?? ""),
      }));
      console.log(`    b399 ${theme} ${width}: ${JSON.stringify(after)}`);
      if (after.box !== NEXT) throw new Error(`b399: the box holds "${after.box}", not the waiting message`);
      if (after.card || after.interrupted) throw new Error("b399: Esc asked or interrupted while a message waited");
      if (after.chips !== 0) throw new Error("b399: the message still waits in the queue");
    },
  });
}
