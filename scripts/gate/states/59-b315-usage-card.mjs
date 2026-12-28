// Gate states: B315 (Mac QA run 2026-10-23, CC 2.1.309, case C37) - the /usage card.
// (a) a "contributing" row Claude Code wrapped onto two lines reads as one row ("...md in parts ...");
// (b) skill / command names are no longer cut at 16ch while the bar column has hundreds of px free:
// the label column sizes to the card's longest label, capped (48ch, 45% of the row), and only
// beyond the cap truncates with an ellipsis and the full name in `title`.
// The screen (tui-fixtures/usage-tui-wrapped-row-2.1.309.txt, mock names) goes into the pane's
// hidden terminal as in 278. Dark in a wide 1600 px window (where the QA run saw the cut names),
// light in a narrow one (the pane ~620 px), where one name longer than the cap is added: it alone
// truncates, with its full text in `title`.
// B322: the plan-limit rows' bars start in the tables' column (one shared name column), and no
// limit label is cut.
// B323 (C37): while the card is up, the header says no "question" and the pane does not glow.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, mustNotAsk } from "../helpers.mjs";

const B315_USAGE = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "usage-tui-wrapped-row-2.1.309.txt"), "utf8")
  .split("\n---\n")[1]
  .split("\n")
  .join("\r\n");
const OVER_CAP = "/gamma-plugin-with-a-long-name:a-very-long-skill-name-indeed";
const B315_NARROW = B315_USAGE.replace("   /demo-skill                     1%", `   ${OVER_CAP}  1%`);
if (B315_NARROW === B315_USAGE) throw new Error("b315: the narrow screen's over-cap name was not placed");

// B322: light at 1600 px too (the width the limit / table column gap was measured at), name "-wide".
for (const [theme, width, suffix] of [["dark", 1600, ""], ["light", 680, ""], ["light", 1600, "-wide"]]) {
  const wide = width >= 1600;
  await step(`315-b315-usage-card-${theme}${suffix}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, wide ? B315_USAGE : B315_NARROW]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='usage-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-tui-card']", "the /usage card (wrapped contributing row)");
      // (a) the wrapped row is one row, its tail on the card (not only in the hover text)
      await mustSeeText(p, "md in parts · up to 17k tokens, 3 times", "the wrapped row's second line");
      const recs = await p.locator(".lc-usage-insight").count();
      if (recs !== 6) throw new Error(`b315: expected the 6 recommendation rows, got ${recs}`);
      // the card rises in at a scale: measured before it stands, every gap is a few px short
      await p.waitForFunction(() => document.querySelector("[data-testid='usage-tui-card']")?.getAnimations().every((a) => a.playState !== "running"), null, { timeout: 5000 });
      // (b) the label column
      const m = await p.evaluate(() => {
        const card = document.querySelector("[data-testid='usage-tui-card']");
        const rows = [...document.querySelectorAll(".lc-usage-table:not(.lc-usage-limits) .lc-usage-row")].map((r) => {
          const label = r.querySelector(".lc-usage-label");
          const bar = r.querySelector(".lc-usage-bar");
          return {
            name: label.textContent,
            cut: label.scrollWidth > label.clientWidth + 1,
            title: label.getAttribute("title"),
            labelLeft: Math.round(label.getBoundingClientRect().left),
            barLeft: Math.round(bar.getBoundingClientRect().left),
            barW: Math.round(bar.getBoundingClientRect().width),
            // the space between the name's drawn end and its bar (a cut name ends at its box)
            gap: Math.round(bar.getBoundingClientRect().left - (label.getBoundingClientRect().left + Math.min(label.scrollWidth, label.clientWidth))),
          };
        });
        // B322: the plan-limit rows' bars start in the same column as the tables'
        const limits = [...document.querySelectorAll(".lc-usage-limits .lc-usage-row")].map((r) => {
          const label = r.querySelector(".lc-usage-label");
          return {
            name: label.textContent,
            cut: label.scrollWidth > label.clientWidth + 1,
            barLeft: Math.round(r.querySelector(".lc-usage-bar").getBoundingClientRect().left),
          };
        });
        return { cardW: Math.round(card.getBoundingClientRect().width), rows, limits };
      });
      const cut = m.rows.filter((r) => r.cut).map((r) => r.name);
      const lefts = new Set(m.rows.map((r) => r.barLeft));
      const minBar = Math.min(...m.rows.map((r) => r.barW));
      console.log(`    b315: card ${m.cardW} px, ${m.rows.length} rows, cut [${cut.join(", ")}], bar starts ${[...lefts].join("/")}, narrowest bar ${minBar} px, tightest gap ${Math.min(...m.rows.map((r) => r.gap))} px`);
      if (m.rows.some((r) => r.title !== r.name)) throw new Error("b315: a label without its full name in title");
      if (lefts.size !== 1) throw new Error(`b315: the bars do not start at one column across the tables (${[...lefts].join(", ")})`);
      const limitLefts = [...new Set(m.limits.map((l) => l.barLeft))];
      console.log(`    b322: ${m.limits.length} limit rows, bars start ${limitLefts.join("/")} (tables ${[...lefts].join("/")}), cut [${m.limits.filter((l) => l.cut).map((l) => l.name).join(", ")}]`);
      if (!m.limits.length) throw new Error("b322: the screen drew no limit rows to compare");
      if (limitLefts.length !== 1 || !lefts.has(limitLefts[0])) throw new Error(`b322: the limit bars (${limitLefts.join(", ")}) and the table bars (${[...lefts].join(", ")}) do not share one column`);
      if (m.limits.some((l) => l.cut)) throw new Error(`b322: a limit label is cut: ${JSON.stringify(m.limits)}`);
      const expectCut = wide ? [] : [OVER_CAP];
      if (cut.join("|") !== expectCut.join("|")) throw new Error(`b315: names cut in a ${m.cardW} px card: [${cut.join(", ")}], expected [${expectCut.join(", ")}]`);
      const tight = m.rows.filter((r) => r.gap < 8).map((r) => `${r.name} ${r.gap} px`);
      if (tight.length) throw new Error(`b315: a name runs within 8 px of its bar: ${tight.join(", ")}`);
      if (minBar < 80) throw new Error(`b315: the bar column is squeezed to ${minBar} px`);
      // B323: the report asks nothing - no "question" in the header, no question glow.
      await mustNotAsk(p, "b323");
    },
  });
}
