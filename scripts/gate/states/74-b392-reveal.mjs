// Gate state: B392 (report 2026-10-27-1154: beside "Open in default app" he misses opening the folder
// the file sits in). A file link from the conversation opens the drawer; its second row carries
// "Show in Explorer" on Windows and "Show in Finder" on the Mac, next to "Open in default app", on
// one line inside the drawer, in both themes; in a narrow window (the drawer ~340 px) both are icons
// with the name in the tooltip and aria-label, since the words pushed "Open in default app" out.
// The click hands the absolute path to the backend's reveal command.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const INIT = `window.__mockFilePreview = {
  "docs/release-notes.md": { contents: "# Release notes\\n\\n- The spinner keeps its height.\\n- Long replies stream.\\n", path: "C:/mock/alpha/docs/release-notes.md", root: "agent root" }
};`;

const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Read"], mcp_servers: [], plugins: [] },
  { type: "assistant", message: { id: "b392_1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Updated `docs/release-notes.md` with both fixes." }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 2100, session_id: sid, usage: { input_tokens: 600, output_tokens: 20 } },
];

for (const [theme, platform, width, label] of [
  ["dark", "win", 1440, "Show in Explorer"],
  ["light", "mac", 1440, "Show in Finder"],
  ["light", "win", 760, "Show in Explorer"],
]) {
  await step(`392-reveal-${platform}-${theme}-${width}`, {
    theme,
    platform,
    width,
    extraInit: INIT,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.locator("code[role='link']", { hasText: "docs/release-notes.md" }).first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='file-reveal']", "the Show in folder button");
      const got = await p.evaluate(() => {
        const r = document.querySelector("[data-testid='file-reveal']");
        const o = document.querySelector("[data-testid='file-open-default']");
        const rb = r.getBoundingClientRect();
        const ob = o.getBoundingClientRect();
        const head = document.querySelector("[data-testid='file-drawer-head-row2']").getBoundingClientRect();
        const label = (el) => getComputedStyle(el.querySelector(".lc-fd-btn-label")).display !== "none";
        return {
          name: r.getAttribute("aria-label"),
          labels: label(r) && label(o),
          disabled: r.disabled,
          oneLine: rb.height < 30 && ob.height < 30,
          sameRow: Math.abs(rb.top - ob.top) < 4,
          overlap: rb.right > ob.left + 1,
          inside: rb.left >= head.left - 1 && ob.right <= head.right + 1,
        };
      });
      console.log(`    b392 ${platform} ${theme} ${width}: ${JSON.stringify(got)}`);
      if (got.name !== label) throw new Error(`b392: the button is named "${got.name}", expected "${label}"`);
      // a narrow drawer (760 px window) keeps both as icons; a wide one shows the words
      if (got.labels !== (width > 1000)) throw new Error(`b392: labels shown = ${got.labels} at ${width} px`);
      if (got.disabled) throw new Error("b392: the button is disabled with the file loaded");
      if (!got.oneLine || !got.sameRow || got.overlap || !got.inside) throw new Error(`b392: the two buttons do not sit on one row (${JSON.stringify(got)})`);
      await p.locator("[data-testid='file-reveal']").click();
      await settle(p, 200);
      const revealed = await p.evaluate(() => window.__mockRevealed);
      if (revealed?.[0] !== "C:/mock/alpha/docs/release-notes.md") throw new Error(`b392: the backend got ${JSON.stringify(revealed)}`);
    },
  });
}
