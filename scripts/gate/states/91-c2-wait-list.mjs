// Gate states C2 (the maintainer's pick A, 2026-12-20, docs/redesign/c2): the messages that wait are one
// list above the composer - Claude Code's queue, what Mizar holds, what is parked - each row with when
// it goes. B911: that list is the last rows of the bottom panel. B873: in a narrow pane the rows showed
// no text and their buttons ran over the frame.
import { step, settle, spawnAndStream, spawnAgent } from "../harness.mjs";
import { convo, sid } from "../fixtures.mjs";
import { dockFits } from "../helpers.mjs";

const RULE = "─".repeat(120);
const fiveWait = async (p) => {
  await p.evaluate(([s, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text, attachmentPaths: [], msgId: "c2", midTurn: true } })), [sid, "Check the release notes before the tag, the last one listed an internal id"]);
  await settle(p, 300);
  for (const n of [1, 2, 3]) {
    const rows = ["⏺ Bash(pnpm test)", "", `✻ Levitating… (${n}s · ↓ 3.1k tokens · esc to interrupt)`, "", RULE, "❯ ", RULE, "  ⏵⏵ auto mode on"];
    await p.evaluate(([s, c]) => window.__mockEmit("session:" + s, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 250);
  }
  const box = p.locator(".lc-grid > .lc-pane").first().locator("[data-testid='composer']");
  for (const [text, key] of [
    ["Then compare the two exports and tell me which one is complete", "Alt+Enter"],
    ["/compact", "Enter"],
    ["idea: the strip could show the worker's last card", "Meta+Shift+Enter"],
    ["ask about the nightly run and the old receipts file", "Meta+Shift+Enter"],
  ]) {
    await box.click({ force: true });
    await box.fill(text);
    await p.keyboard.press(key);
    await settle(p, 350);
  }
};
const read = (p) =>
  p.evaluate(() => {
    const lists = [...document.querySelectorAll("[data-testid='dock']")].filter((d) => d.querySelector(".lc-wait-row"));
    const frame = lists[0]?.getBoundingClientRect();
    return {
      lists: lists.length,
      outside: [...document.querySelectorAll(".lc-wait-row")].filter((r) => !r.closest("[data-testid='dock']")).length,
      rows: [...document.querySelectorAll(".lc-wait-row")].map((r) => {
        const t = r.querySelector(".lc-wait-text").getBoundingClientRect();
        return { kind: r.dataset.kind, when: r.querySelector(".lc-wait-end > .lc-wait-when").textContent, text: Math.round(t.width), inside: [...r.querySelectorAll("*")].every((e) => e.getBoundingClientRect().right <= frame.right + 1) };
      }),
    };
  });

for (const [name, width, hover] of [["wide", 1512, true], ["narrow", 660, false], ["narrow-hover", 660, true]])
  await step(`91-c2-wait-list-${name}-dark`, {
    theme: "dark",
    width: 1512,
    height: 854,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      if (name !== "wide") await spawnAgent(p, "beta");
      await fiveWait(p);
      await p.setViewportSize({ width, height: 854 });
      await settle(p, 500);
      if (hover) await p.locator(".lc-wait-row").first().hover();
      else await p.mouse.move(5, 400);
      await settle(p, 250);
      const g = await read(p);
      console.log(`    c2 ${name}: ${JSON.stringify(g)}`);
      if (g.lists !== 1 || g.outside) throw new Error(`c2: ${g.lists} panels with waiting rows, ${g.outside} rows outside them, wanted one panel`);
      // the panel is capped (five rows take 170 px at most, 90 in a narrow pane) and scrolls inside
      const panel = await dockFits(p, `c2 ${name}`, { long: /lc-wait-text/ });
      if (panel.sum !== "5 messages wait") throw new Error(`c2: the panel says "${panel.sum}"`);
      if (g.rows.map((r) => r.kind).join() !== "cc,held,held,parked,parked") throw new Error(`c2: the rows: ${JSON.stringify(g.rows)}`);
      if (g.rows.map((r) => r.when).join() !== "next pause,after this turn,after this turn,when you send it,when you send it") throw new Error(`c2: when they go: ${JSON.stringify(g.rows)}`);
      if (g.rows.some((r) => !r.inside || r.text < 40)) throw new Error(`b873: a row without its text, or past the frame: ${JSON.stringify(g.rows)}`);
      if (name === "narrow-hover") {
        // the actions come with the whole text, a click away
        await p.locator("[data-testid='tray-item-text']").first().click();
        await settle(p, 250);
        const open = await p.evaluate(() => { const r = document.querySelector(".lc-wait-row"), f = r.closest("[data-testid='dock']").getBoundingClientRect(); return [...r.querySelectorAll("button")].map((b) => ({ t: b.textContent, in: b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().right <= f.right + 1 })); });
        if (open.map((b) => b.t).join() !== "Copy,Send now,Edit,Remove" || open.some((b) => !b.in)) throw new Error(`b873: the opened row's actions: ${JSON.stringify(open)}`);
        await dockFits(p, "c2 opened");
      }
    },
  });

// B885: a parked picture without words had no text to click, and in a narrow pane only that click brings
// its actions - it could be neither sent nor removed with the mouse.
await step("91-c2-wait-list-narrow-picture-dark", {
  theme: "dark",
  width: 1512,
  height: 854,
  drive: async (p) => {
    await p.evaluate((s) => window.localStorage.setItem(`lc-waiting-room:${s}`, JSON.stringify([{ id: "pic", text: "", parkedAt: 1, attachments: [{ path: "/mock/alpha/shot.png", name: "shot.png" }] }])), sid);
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await spawnAgent(p, "beta");
    await p.setViewportSize({ width: 660, height: 854 });
    await settle(p, 500);
    const row = p.locator(".lc-wait-row[data-kind='parked']");
    const width = await p.evaluate(() => Math.round(document.querySelector("[data-testid='dock']").getBoundingClientRect().width));
    if (width > 380) throw new Error(`b885: the list is ${width} px wide, not a narrow pane`);
    await row.locator("[data-testid='tray-item-text']").click();
    await settle(p, 250);
    const acts = await row.locator(".lc-wait-acts button").evaluateAll((bs) => bs.filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.textContent));
    if (!["Send now", "Edit", "Remove"].every((a) => acts.includes(a))) throw new Error(`b885: the opened row's actions: ${acts}`);
  },
});
