// Gate states: B327 (Mac scenarios 2026-10-23) - each platform names its own keys. A Mac showed
// "Ctrl+Shift+M", "1 stashed · Ctrl+S" and a shortcut list that named Broadcast ⌘⇧Enter, a key that
// parks there; it reads ⌘ for the keys it answers as ⌘ and ⌃⇧↵ for Broadcast (the send menu's
// key). Windows keeps Ctrl+... words. Dark wide, light narrow (~760), on each platform.
// B331: Park is in the list too, ⇧⌘↵ on a Mac (B356: Apple's modifier order) and Alt+Shift+Enter on Windows (the shot shows it
// next to Broadcast).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, dialogAtRest } from "../helpers.mjs";

const KEYS = {
  mac: {
    rows: { "Broadcast prompt to all ready sessions": "⌃⇧↵", "Minimize the active pane to the dock": "⇧⌘M", "Put the draft aside (stash)": "⌘S", "Open command palette": "⌘K", "Park the draft in this session's waiting room": "⇧⌘↵" },
    chip: "1 stashed · ⌘S",
    chipTitle: "⌘S on an empty field",
    minimize: "(⇧⌘M)",
  },
  win: {
    rows: { "Broadcast prompt to all ready sessions": "Ctrl+Shift+Enter", "Minimize the active pane to the dock": "Ctrl+Shift+M", "Put the draft aside (stash)": "Ctrl+S", "Open command palette": "Ctrl+K", "Park the draft in this session's waiting room": "Alt+Shift+Enter" },
    chip: "1 stashed · Ctrl+S",
    chipTitle: "Ctrl+S on an empty field",
    minimize: "(Ctrl+Shift+M)",
  },
};
const fail = (what, data) => {
  throw new Error(`b327: ${what}: ${JSON.stringify(data)}`);
};

for (const platform of ["mac", "win"]) {
  for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
    const tag = `${platform}-${theme}`;
    const want = KEYS[platform];

    await step(`327-shortcuts-${tag}`, {
      theme,
      width,
      platform,
      drive: async (p) => {
        await p.keyboard.press("Shift+Slash");
        await dialogAtRest(p);
        await settle(p, 300);
        const g = await p.evaluate(() => {
          const rows = [...document.querySelectorAll(".lc-keys li")].map((li) => {
            const k = li.querySelector("kbd");
            const kr = k?.getBoundingClientRect();
            const lr = li.getBoundingClientRect();
            return { label: li.querySelector(".label")?.textContent ?? "", key: k?.textContent ?? "", spill: kr ? kr.right > lr.right + 0.5 || kr.left < lr.left - 0.5 : true };
          });
          // the Broadcast row on screen for the shot
          [...document.querySelectorAll(".lc-keys li")].find((li) => /^Broadcast/.test(li.textContent ?? ""))?.scrollIntoView({ block: "center" });
          return rows;
        });
        await settle(p, 200);
        const byLabel = Object.fromEntries(g.map((r) => [r.label, r.key]));
        console.log(`    b327 shortcuts ${tag}: ${JSON.stringify(Object.keys(want.rows).map((l) => [l, byLabel[l]]))}`);
        for (const [label, key] of Object.entries(want.rows)) {
          if (byLabel[label] !== key) fail(`the shortcut list names "${label}" ${byLabel[label]}, not ${key}`, tag);
        }
        if (platform === "mac") {
          const words = g.filter((r) => /Ctrl|Cmd|Shift\+|Alt\+/.test(r.key));
          if (words.length) fail("a Mac row spells a modifier as a word", words);
        } else {
          const glyphs = g.filter((r) => /[⌘⌃⇧⌥↵]/.test(r.key));
          if (glyphs.length) fail("a Windows row shows a Mac glyph", glyphs);
        }
        const spill = g.filter((r) => r.spill);
        if (spill.length) fail("a key chip runs out of its row", spill);
      },
    });

    await step(`327-stash-chip-${tag}`, {
      theme,
      width,
      platform,
      drive: async (p) => {
        await spawnAndStream(convo.slice(0, 4), sid)(p);
        const box = p.locator("[data-testid='composer']").first();
        await box.click({ force: true });
        await box.fill("A draft to put aside for a moment");
        // the composer answers ctrlKey || metaKey on both platforms
        await p.keyboard.press("Control+s");
        await settle(p, 300);
        await mustSee(p, "[data-testid='stash-chip']", "the stash chip");
        const g = await p.evaluate(() => {
          const chip = document.querySelector("[data-testid='stash-chip']");
          const pane = chip?.closest(".lc-pane")?.getBoundingClientRect();
          const r = chip?.getBoundingClientRect();
          return {
            text: chip?.textContent ?? null,
            title: chip?.getAttribute("title") ?? null,
            inPane: !!(r && pane && r.left >= pane.left && r.right <= pane.right),
            minimize: document.querySelector("[data-testid='pane-minimize']")?.getAttribute("title") ?? null,
            box: document.querySelector("[data-testid='composer']")?.value ?? null,
          };
        });
        console.log(`    b327 stash ${tag}: ${JSON.stringify(g)}`);
        if (g.box !== "") fail("the draft did not go aside", g);
        if (g.text !== want.chip) fail(`the stash chip reads ${g.text}, not ${want.chip}`, g);
        if (!g.title?.includes(want.chipTitle)) fail(`the chip's title does not name ${want.chipTitle}`, g);
        if (!g.inPane) fail("the stash chip runs out of its pane", g);
        if (!g.minimize?.endsWith(want.minimize)) fail(`the Minimize title does not end ${want.minimize}`, g);
      },
    });
  }
}
