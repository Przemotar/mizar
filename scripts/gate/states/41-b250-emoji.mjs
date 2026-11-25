// Gate states: B250 B23 (QA run case C25) - a flag emoji (🇯🇵) drew as the letters "JP" on
// Windows: Segoe UI Emoji has no flag glyphs. The app bundles a flags-only colour face
// (`src/theme/flag-emoji.css`, regional indicators only) and puts it first in the stacks on Windows.
// A user bubble and a Markdown table cell carry two flags next to a ZWJ sequence and a skin tone;
// on Windows each flag is one glyph (about one emoji wide, not two letters) and the other emoji keep
// the system font. On the Mac state the face is not in the stack (Apple draws its own flags; on a
// Windows host the Mac state shows the letters - that is the host's font, not the app's).
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const EMOJI = "🇯🇵 🇵🇱 👩‍💻 👍🏽";
const reply = [
  "Here they are side by side:",
  "",
  "| Kind | Emoji |",
  "| --- | --- |",
  `| flags | 🇯🇵 🇵🇱 |`,
  `| others | 👩‍💻 👍🏽 |`,
  `| mixed | ${EMOJI} |`,
  "",
  `And inline: \`${EMOJI}\` in code.`,
].join("\n");

const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: [], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: `Show these in a table: ${EMOJI}` } },
  { type: "assistant", message: { id: "msg_b23", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: reply }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 1500, session_id: sid },
];

/** Widths of every rendered occurrence of each emoji (a Range around its text, so no wrapper is
 *  needed), where it sits (a table cell, code, or the user's bubble), and the face its parent asks for. */
const measure = (p) => p.evaluate((list) => {
  const out = [];
  const walker = document.createTreeWalker(document.querySelector(".lc-pane") ?? document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    for (const e of list) {
      let from = 0;
      for (let at = n.data.indexOf(e, from); at >= 0; at = n.data.indexOf(e, from)) {
        const r = document.createRange();
        r.setStart(n, at);
        r.setEnd(n, at + e.length);
        const el = n.parentElement;
        const where = el.closest("td") ? "td" : el.closest("code") ? "code" : el.closest(".lc-user-msg") ? "user" : el.tagName.toLowerCase();
        const cs = getComputedStyle(el);
        // The same text without the bundled face: what the system font alone draws there.
        const probe = document.createElement("span");
        probe.textContent = e;
        probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-size:${cs.fontSize};font-family:${cs.fontFamily.replace(/"Mizar Flags",\s*/, "")}`;
        el.appendChild(probe);
        const bare = probe.getBoundingClientRect().width;
        probe.remove();
        const w = r.getBoundingClientRect().width;
        out.push({ e, where, w: Math.round(w * 10) / 10, bare: Math.round(bare * 10) / 10, em: Math.round((w / parseFloat(cs.fontSize)) * 100) / 100, font: cs.fontFamily });
        from = at + e.length;
      }
    }
  }
  return out;
}, ["🇯🇵", "🇵🇱", "👩‍💻", "👍🏽"]);

for (const [platform, theme, width] of [["win", "dark", 1440], ["mac", "light", 760]]) {
  await step(`250-b23-flag-emoji-${platform}-${theme}`, {
    width, height: 800, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 500);
      // The user's own bubble: a message sent from the composer.
      const composer = p.locator("[data-testid='composer']").first();
      await composer.click({ force: true });
      await composer.fill(`Flags: ${EMOJI}`);
      await p.keyboard.press("Enter");
      await p.locator(".lc-user-msg").last().waitFor({ timeout: 4000 });
      await settle(p, 400);
      await p.evaluate(async () => {
        await document.fonts.load('16px "Mizar Flags"', "🇯🇵");
        await document.fonts.ready;
      });
      await settle(p, 200);
      const rows = await measure(p);
      const platformAttr = await p.evaluate(() => document.documentElement.dataset.platform);
      console.log(`    b23 ${platform}-${theme}: html[data-platform=${platformAttr}] ${JSON.stringify(rows.map(({ e, where, w, bare, em }) => `${e}@${where}:${w}px/${em}em (system ${bare})`))}`);
      if (rows.filter((r) => r.where === "td").length < 4) throw new Error(`b23: the table cells are not drawn: ${JSON.stringify(rows)}`);
      if (!rows.some((r) => r.e === "🇯🇵" && r.where === "user")) throw new Error("b23: the flag in the user's bubble is not drawn");
      const usesFace = rows.filter((r) => /Mizar Flags/.test(r.font));
      if (platform === "mac") {
        if (platformAttr !== "mac") throw new Error(`b23: <html> says ${platformAttr} on the Mac`);
        if (usesFace.length) throw new Error("b23: the bundled flag face is in the stack on the Mac (Apple draws its own flags)");
        return;
      }
      if (platformAttr !== "win") throw new Error(`b23: <html> says ${platformAttr} on Windows`);
      if (usesFace.length !== rows.length) throw new Error("b23: a stack on Windows lacks the flag face");
      const loaded = await p.evaluate(() => [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Mizar Flags" && f.status === "loaded"));
      if (!loaded) throw new Error("b23: the flag face did not load (CSP, path, or the asset is missing from dist)");
      // One glyph: the bundled face's flag advance is 1 em, 1.2 em with its `size-adjust` (the
      // system emoji next to it are ~1.23 em); the two letters a system without flags draws are
      // about 0.76-0.85 em together (measured on Windows, Chromium).
      for (const flag of rows.filter((r) => /🇯🇵|🇵🇱/.test(r.e))) {
        if (Math.abs(flag.em - 1.2) > 0.08) throw new Error(`b23: ${flag.e} in ${flag.where} is ${flag.em} em wide - not the bundled flag glyph`);
      }
      // Every other emoji keeps the system font: the same width with or without the face.
      for (const other of rows.filter((r) => !/🇯🇵|🇵🇱/.test(r.e))) {
        if (Math.abs(other.w - other.bare) > 0.5) throw new Error(`b23: ${other.e} in ${other.where} changed width with the flag face (${other.w} vs ${other.bare})`);
      }
    },
  });
}
