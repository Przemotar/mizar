// Gate states: B416 (report 2026-11-01-1749, owner: "shouldn't this subagents panel have the same
// 'working' animation the session header has while the session works?"). The FOLDED subagents line
// carries the header's band while a subagent runs: the background strength, moved by transform,
// clipped by the line, under its words. Nothing when every subagent is done, nothing with motion
// off. The shot pauses the band mid-line. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const agent = (id, msAgo, desc) =>
  `{ agent_id: "${id}", tool_use_id: "toolu_${id}", agent_type: "general-purpose", description: "${desc}", model: "opus", spawn_depth: 1, last_activity_ms: Date.now() - ${msAgo}, first_activity_ms: Date.now() - 300000, has_transcript: true, last_line: "Bash", stopped_by_user: false }`;
const FOLDED = `window.localStorage.setItem("claude-launcher:subagents-collapsed", "1");`;
const RUNNING = `window.__mockSubagents = [${agent("a1", 1500, "Map the frontend")}, ${agent("a2", 900000, "Map the Rust side")}];` + FOLDED;
const ALL_DONE = `window.__mockSubagents = [${agent("a2", 900000, "Map the Rust side")}];` + FOLDED;

const sweepOf = (p) =>
  p.evaluate(() => {
    const head = document.querySelector("[data-testid='subagents-fold']");
    const band = head?.querySelector("[data-testid='subagents-head-sweep']");
    if (!band) return { band: false };
    const cs = getComputedStyle(band, "::before");
    const hr = head.getBoundingClientRect();
    const br = band.getBoundingClientRect();
    return {
      band: true,
      anim: cs.animationName,
      clipped: getComputedStyle(head).overflow === "hidden",
      inside: br.left >= hr.left - 0.5 && br.right <= hr.right + 0.5 && br.top >= hr.top - 0.5 && br.bottom <= hr.bottom + 0.5,
      // the words paint over the band: they are positioned and come after it
      wordsOver: [...head.children].filter((c) => c !== band).every((c) => getComputedStyle(c).position === "relative"),
    };
  });

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`80-b416-fold-sweep-running-${theme}`, {
    theme,
    platform,
    width,
    extraInit: RUNNING,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await mustSee(p, "[data-testid='subagent-strip-collapsed']", "the folded subagents line");
      await p.waitForSelector("[data-testid='subagents-head-sweep']", { timeout: 6000 }).catch(() => {});
      const s = await sweepOf(p);
      if (!s.band) throw new Error("b416: the folded line with a running subagent has no band");
      if (s.anim !== "lc-b217-sweep") throw new Error(`b416: the band does not move with the header's sweep (${s.anim})`);
      if (!s.clipped || !s.inside) throw new Error(`b416: the band is not clipped by the line (${JSON.stringify(s)})`);
      if (!s.wordsOver) throw new Error("b416: the line's words are not painted over the band");
      // the shot: the band paused in the middle of the line
      await p.addStyleTag({ content: ".lc-subagents-head-sweep::before { animation-play-state: paused !important; animation-delay: -2.2s !important; }" });
      await settle(p, 200);
    },
  });
  await step(`80-b416-fold-sweep-all-done-${theme}`, {
    theme,
    platform,
    width,
    extraInit: ALL_DONE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await mustSee(p, "[data-testid='subagent-strip-collapsed']", "the folded subagents line");
      await settle(p, 300);
      const s = await sweepOf(p);
      if (s.band) throw new Error("b416: a folded line with nothing running carries the band");
      // B592 (report 2026-11-21-0055): opened, the head's hover background ended before the
      // "N done" chip (a button of its own beside it), so the row read as two mismatched blocks.
      // The hover is the whole row's: one background from the caret to the row's end, under the
      // chip too. The shot: the opened strip, the head hovered.
      await p.locator("[data-testid='subagents-fold']").first().click();
      await mustSee(p, "[data-testid='panel-agents-finished-fold']", "the opened strip's done toggle");
      await p.locator("[data-testid='subagents-fold']").first().hover();
      await settle(p, 250);
      const h = await p.evaluate(() => {
        const head = document.querySelector("[data-testid='subagents-fold']");
        const row = head.closest(".lc-subagents-headrow");
        const done = row.querySelector("[data-testid='panel-agents-finished-fold']");
        const clear = (c) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
        const rr = row.getBoundingClientRect();
        const dr = done.getBoundingClientRect();
        return {
          rowBg: !clear(getComputedStyle(row).backgroundColor),
          headBg: !clear(getComputedStyle(head).backgroundColor),
          chipInRow: dr.left >= rr.left - 0.5 && dr.right <= rr.right + 0.5,
        };
      });
      if (!h.rowBg || h.headBg || !h.chipInRow)
        throw new Error(`b592: the hovered head does not light the whole row under the done chip (${JSON.stringify(h)})`);
    },
  });
}

// motion off: no band, the running chip's dot says it
await step("80-b416-fold-sweep-motion-off-dark", {
  platform: "win",
  extraInit: RUNNING + `window.localStorage.setItem("claude-launcher:motion", "off");`,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await mustSee(p, "[data-testid='subagent-strip-collapsed']", "the folded subagents line");
    await p.evaluate(() => document.documentElement.setAttribute("data-motion", "off"));
    await settle(p, 200);
    const shown = await p.evaluate(() => {
      const band = document.querySelector("[data-testid='subagents-head-sweep']");
      return band ? getComputedStyle(band).display !== "none" : false;
    });
    if (shown) throw new Error("b416: the band shows with motion off");
  },
});
