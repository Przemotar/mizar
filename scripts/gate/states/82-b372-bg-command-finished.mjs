// Gate states: B372 (report 2026-10-26-0915, the maintainer's pick the same day). A session whose main turn ended
// with only a background command still running read "background 0:07 · you can write" in the header
// and the sidebar, like a running one. It reads as any finished turn now - "your turn" until he
// looks, then "idle" - with the command as a quiet grey note ("· 1 in background"); no band.
// Two panes: alpha's turn ends with its build in the background while beta is the active pane
// (unseen: "your turn", warm), then alpha is clicked (seen: "idle"). Dark Windows wide, light Mac narrow.
import { sid, convo, B14_BG_START } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const header = (p) =>
  p.evaluate((s) => {
    const pane = [...document.querySelectorAll(".lc-grid > .lc-pane")].find((el) => el.querySelector(".lc-pane-header .agent")?.textContent === s);
    const sig = pane?.querySelector("[data-testid='pane-signal']");
    const note = sig?.querySelector("[data-testid='pane-signal-note']");
    const row = [...document.querySelectorAll("[data-testid='sidebar-session-row']")].find((e) => e.querySelector(".name").textContent === s);
    return {
      attn: pane?.getAttribute("data-attn") ?? null,
      warm: pane?.getAttribute("data-warm") ?? null,
      text: sig?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      note: note?.textContent ?? null,
      noteColor: note ? getComputedStyle(note).color : null,
      mutedColor: getComputedStyle(document.documentElement).getPropertyValue("--fg-muted").trim(),
      band: pane ? getComputedStyle(pane.querySelector(".lc-pane-sweep"), "::before").animationName : null,
      // what the left panel's row says, and whether it is lit
      row: row?.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? null,
      lit: row?.closest(".lc-row").classList.contains("is-lit") ?? null,
    };
  }, "alpha");

for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 1000]]) {
  await step(`82-b372-bg-command-finished-${theme}`, {
    theme,
    platform,
    width,
    height: 860,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 2), sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 300);
      // alpha's turn ends with its build in the background while beta is the active pane
      await emit(p, sid, [...convo.slice(2, 4), ...B14_BG_START, convo[convo.length - 1]], 60);
      await settle(p, 1500);
      const unseen = await header(p);
      console.log(`    b372 ${theme} unseen: ${JSON.stringify(unseen)}`);
      if (unseen.attn !== "needs-you" || !/^Your turn/.test(unseen.text ?? "") || (unseen.lit !== null && (unseen.row !== "your turn" || !unseen.lit))) throw new Error(`b372: an unseen finished turn with a background command is not his turn: ${JSON.stringify(unseen)}`);
      if (unseen.note !== " · 1 in background") throw new Error(`b372: the background note is missing: ${JSON.stringify(unseen)}`);
      if (unseen.band !== "none") throw new Error(`b372: the pane still runs the background band (${unseen.band})`);
      // he looks at alpha
      await p.locator(".lc-grid > .lc-pane").first().click({ position: { x: 200, y: 200 } });
      await settle(p, 800);
      const seen = await header(p);
      console.log(`    b372 ${theme} seen: ${JSON.stringify(seen)}`);
      if (seen.attn !== "quiet" || !/^Idle · 1 in background$/.test(seen.text ?? "") || (seen.lit !== null && (seen.row !== null || seen.lit))) throw new Error(`b372: a seen finished turn with a background command: ${JSON.stringify(seen)}`);
      await mustSee(p, "[data-testid='pane-signal-note']", "the background note");
    },
  });
}
