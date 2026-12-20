// Gate states: B246 / B247 / B248 (owner 2026-10-19, two shots):
//  - B246 "why, when I click a picture the agent read, does it not show it in the image preview?" -
//    the picture on a group's header opens the preview;
//  - B248 "when you put several pictures in a session, the arrows do not move between them" - the
//    preview walks every picture of the conversation, not only the one message's;
//  - B247 "show the diff right away when I click the (+ -) of a file edit" - the group opens with its
//    edits' diffs showing.
// Two separate reads (two results, one picture each), then an edit. Mock names, a repo render.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { foldPictureGroups } from "../helpers.mjs";

const PNG_A = (await import("node:fs")).readFileSync(new URL("../../../screenshots/state-1-dark.png", import.meta.url)).toString("base64");
const PNG_B = (await import("node:fs")).readFileSync(new URL("../../../screenshots/state-2-dark.png", import.meta.url)).toString("base64");
const img = (data) => [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
const CONVO = [
  convo[0],
  { type: "assistant", message: { id: "msg_i1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Looking at the two renders." }, { type: "tool_use", id: "tu_i1", name: "Read", input: { file_path: "/mock/alpha/render-before.png" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_i1", content: img(PNG_A) }] } },
  { type: "assistant", message: { id: "msg_i2", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "And the one after the change." }, { type: "tool_use", id: "tu_i2", name: "Read", input: { file_path: "/mock/alpha/render-after.png" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_i2", content: img(PNG_B) }] } },
  { type: "assistant", message: { id: "msg_i3", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Trimming the margin." }, { type: "tool_use", id: "tu_e9", name: "Edit", input: { file_path: "/mock/alpha/src/keys.ts", old_string: "const MARGIN = 8;\nconst GAP = 4;", new_string: "const MARGIN = 0;\nconst GAP = 4;\nconst TRIM = true;" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_e9", content: "The file /mock/alpha/src/keys.ts has been updated." }] } },
  { type: "assistant", message: { id: "msg_i4", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Done." }], usage: { input_tokens: 4200, output_tokens: 120 } } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9000, session_id: sid, usage: { input_tokens: 4200, output_tokens: 120 } },
];
const lightbox = (p) => p.evaluate(() => {
  const lb = document.querySelector("[data-testid='image-lightbox']");
  return lb ? { src: (document.querySelector("[data-testid='image-lightbox-full']")?.getAttribute("src") ?? "").slice(-40), count: document.querySelector("[data-testid='image-lightbox-count']")?.textContent ?? null } : null;
});

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`246-images-diff-${platform}-${theme}`, {
    width: 1512, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream(CONVO, sid)(p);
      await settle(p, 600);
      await foldPictureGroups(p);
      const thumbs = p.locator("[data-testid='nc-group-thumb']");
      if ((await thumbs.count()) < 2) throw new Error(`b246: the two reads' groups should each show a thumbnail, found ${await thumbs.count()}`);
      // B246: the header's picture opens the preview (it used to fold / unfold the group)
      await thumbs.nth(0).click();
      await settle(p, 400);
      const first = await lightbox(p);
      console.log(`    b246 ${platform}: header thumb -> ${JSON.stringify(first)}`);
      if (!first) throw new Error("b246: a click on the group's picture did not open the preview");
      // B248: the arrow walks to the OTHER read's picture (another message)
      await p.keyboard.press("ArrowRight");
      await settle(p, 300);
      const second = await lightbox(p);
      console.log(`    b248 ${platform}: after ArrowRight -> ${JSON.stringify(second)}`);
      if (!second || second.src === first.src) throw new Error(`b248: the arrow did not move to the next picture of the session: ${JSON.stringify({ first, second })}`);
      if (!/2/.test(second.count ?? "")) throw new Error(`b248: the count does not name the session's pictures: ${second.count}`);
      await p.keyboard.press("Escape");
      await settle(p, 300);
      // B247: the (+ -) of the edit opens it with the diff showing. B858a: one edit is its row alone
      // (a header "Edited 1 file (+N -M)" only repeated it); its +N -M is on the row's own button.
      if ((await p.locator("[data-testid='nc-group-header']", { hasText: "Edited 1 file" }).count()) !== 0) throw new Error("b858a: the one-edit group repeats its row in a header");
      const add = p.locator("[data-testid='nc-action-row']", { hasText: "keys.ts" }).locator("[data-testid='nc-row-stat']").first();
      if ((await add.count()) === 0) throw new Error("b247: the edit's (+ -) is not on its row");
      await add.click();
      await settle(p, 500);
      const diff = await p.locator("[data-testid='nc-diff']").count();
      console.log(`    b247 ${platform}: diffs showing ${diff}`);
      if (diff < 1) throw new Error("b247: the click on (+ -) did not show the diff");
      // B249: the row's "+N -M" and the diff's own agree (they counted unchanged lines before)
      const counts = await p.evaluate(() => ({
        row: [...document.querySelectorAll("[data-testid='nc-action-row']")].find((r) => /keys\.ts/.test(r.textContent ?? ""))?.querySelector("[data-testid='nc-row-stat']")?.textContent?.replace(/\s+/g, "") ?? null,
        diff: [...(document.querySelector("[data-testid='nc-diff'] .lc-nc-dh")?.querySelectorAll(".lc-nc-add, .lc-nc-del") ?? [])].map((e) => e.textContent).join(""),
      }));
      console.log(`    b249 ${platform}: ${JSON.stringify(counts)}`);
      if (counts.row !== counts.diff) throw new Error(`b249: the row says ${counts.row}, the diff ${counts.diff}`);
    },
  });
}

// B266 (report 2026-10-21-1748, "Open file does not work. I cannot zoom the picture"): the picture's
// file is gone (a removed worktree) - the bar says so where Open file was - and the picture zooms:
// a click goes to natural pixels, the wheel zooms further, the bar shows the share of natural size.
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`266-lightbox-zoom-missing-${platform}-${theme}`, {
    width: 1512, height: 900, theme, platform,
    extraInit: `window.__mockMissingPaths = ["/mock/alpha/render-before.png"];`,
    drive: async (p) => {
      await spawnAndStream(CONVO, sid)(p);
      await settle(p, 600);
      await foldPictureGroups(p);
      await p.locator("[data-testid='nc-group-thumb']").nth(0).click();
      await settle(p, 400);
      const gone = await p.locator("[data-testid='image-lightbox-file-gone']").count();
      const open = await p.locator("[data-testid='image-lightbox-open-file']").count();
      if (gone !== 1 || open !== 0) throw new Error(`b266: a missing file should read "File no longer on disk", not offer Open file (gone ${gone}, open ${open})`);
      const full = p.locator("[data-testid='image-lightbox-full']");
      const box = await full.boundingBox();
      await full.click({ position: { x: box.width * 0.25, y: box.height * 0.3 } });
      await settle(p, 400);
      await p.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
      await p.mouse.wheel(0, -100);
      await settle(p, 400);
      const g = await p.evaluate(() => {
        const bar = document.querySelector(".lc-lightbox-bar")?.getBoundingClientRect();
        return {
          zoom: Number(document.querySelector("[data-testid='image-lightbox-full']")?.dataset.zoom),
          level: document.querySelector("[data-testid='image-lightbox-zoom-level']")?.textContent,
          barInWindow: !!bar && bar.left >= 0 && bar.right <= window.innerWidth && bar.bottom <= window.innerHeight,
        };
      });
      console.log(`    b266 ${platform}: ${JSON.stringify(g)}`);
      if (!(g.zoom > 1) || !/%$/.test(g.level ?? "")) throw new Error(`b266: the click and the wheel did not zoom: ${JSON.stringify(g)}`);
      if (!g.barInWindow) throw new Error(`b266: the control bar leaves the window: ${JSON.stringify(g)}`);
    },
  });
}

// B267 (report 2026-10-21-1954, "it shows me the diff, but the lines run off to the right forever and
// I cannot read them - should it wrap?"): a fenced diff in a reply, long lines, a narrow window. Every
// line wraps inside the block (nothing to scroll sideways) and keeps its +/- colour.
const LONG = (w) => (w + " ").repeat(28).trim();
const DIFF_MD = "Proposed diff:\n\n```diff\n@@ 1: description\n-description: \"" + LONG("old") + "\"\n+description: \"" + LONG("new") + "\"\n@@ 2: line 8\n-Used on pilot (a) (`docs/pilot-a/analysis.md`) and run 1 (`docs/run-1/analysis.md`) " + LONG("before") + "\n```\n\nDone.";
const DIFF_CONVO = [
  convo[0],
  { type: "assistant", message: { id: "msg_d1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: DIFF_MD }], usage: { input_tokens: 900, output_tokens: 300 } } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 4000, session_id: sid, usage: { input_tokens: 900, output_tokens: 300 } },
];
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`267-diff-wraps-${platform}-${theme}`, {
    width: 900, height: 700, theme, platform,
    drive: async (p) => {
      await spawnAndStream(DIFF_CONVO, sid)(p);
      await settle(p, 800);
      const g = await p.evaluate(() => {
        const block = document.querySelector("[data-code-block][data-language='diff']");
        const body = block?.querySelector("[data-code-body]");
        const code = block?.querySelector("code");
        // the red and the green of the -/+ lines, beside the default text colour
        const lines = code ? [...code.querySelectorAll("span")].filter((e) => !e.children.length && /description/.test(e.textContent ?? "")).map((e) => getComputedStyle(e).color) : [];
        return block && body ? { wrap: block.getAttribute("data-wrap"), sw: body.scrollWidth, cw: body.clientWidth, h: Math.round(body.getBoundingClientRect().height), coloured: new Set(lines).size } : null;
      });
      console.log(`    b267 ${platform}: ${JSON.stringify(g)}`);
      if (!g) throw new Error("b267: the diff block did not render");
      if (g.wrap !== "true" || g.sw > g.cw + 1) throw new Error(`b267: the diff block scrolls sideways instead of wrapping: ${JSON.stringify(g)}`);
      if (g.coloured < 2) throw new Error(`b267: the wrapped diff lost its +/- colours: ${JSON.stringify(g)}`);
    },
  });
}
