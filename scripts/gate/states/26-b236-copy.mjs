// Gate states: B236 batch 1 - words and copy (docs/redesign/b236/BUILD.md; the critic's findings F5,
// F10, F11, F12, F26, F33, F34, F35, F36, F37, F38). Each state is the surface the finding named, in
// its real surroundings, with a check that fails on the old render.
import { step, settle, ensureSidebar } from "../harness.mjs";
import { mustSee, openRecent } from "../helpers.mjs";

/** The visible text of the open dialog(s). */
const dialogText = (p) => p.evaluate(() => [...document.querySelectorAll("[role='dialog']")].map((d) => d.innerText).join("\n"));

/** F5: a hyphen inside a word, in `sel`'s own font, is no wider than with every font feature off. */
const hyphenIsPlain = async (p, sel, tag) => {
  const r = await p.evaluate((s) => {
    const host = document.querySelector(s);
    if (!host) return null;
    const w = (txt, ff) => {
      const span = document.createElement("span");
      span.style.cssText = `position:absolute;white-space:pre;visibility:hidden;${ff ? `font-feature-settings:${ff};` : ""}`;
      span.textContent = txt;
      host.appendChild(span);
      const v = span.getBoundingClientRect().width;
      span.remove();
      return v;
    };
    return { asDrawn: w("a-b", "") - w("ab", ""), plain: w("a-b", "normal") - w("ab", "normal") };
  }, sel);
  console.log(`    b236-f5 ${tag}: ${JSON.stringify(r)}`);
  if (!r) throw new Error(`b236-f5: ${sel} not on screen`);
  if (r.asDrawn > r.plain + 0.5) throw new Error(`b236-f5: an in-word hyphen draws ${r.asDrawn.toFixed(1)} px wide (plain ${r.plain.toFixed(1)}) - a spaced dash`);
};

/** F10: the platform's notation only - no `Ctrl+` / `Alt+` words on a Mac, no glyphs on Windows. */
const oneNotation = (text, platform, tag) => {
  const wrong = platform === "win" ? text.match(/[⌘⌥⇧]\S*/g) : text.match(/\b(Ctrl|Cmd|Alt|Shift)\+\S+/g);
  if (wrong) throw new Error(`b236-f10 ${tag}: the other platform's notation: ${JSON.stringify(wrong)}`);
};

const NO_STALE_NAMES = [/top bar/i, /left panel/i, /the launcher/i, /hides the bar/i];
const noStaleNames = (text, tag) => {
  const hit = NO_STALE_NAMES.filter((re) => re.test(text)).map(String);
  if (hit.length) throw new Error(`b236-f11/f12 ${tag}: copy names a thing the old way: ${hit.join(", ")}`);
};

for (const platform of ["mac", "win"]) {
  const plat = platform === "win" ? { platform: "win" } : {};
  // F5 + F10 + F11 + F33: the Keyboard shortcuts dialog
  await step(`236-copy-shortcuts-${platform}-dark`, {
    ...plat,
    drive: async (p) => {
      await p.keyboard.press("Shift+Slash");
      await settle(p, 400);
      await mustSee(p, ".lc-keys", "the shortcuts dialog");
      await hyphenIsPlain(p, ".lc-keys li .notes", `shortcuts ${platform}`);
      const text = await dialogText(p);
      noStaleNames(text, "shortcuts");
      oneNotation(text.replace(/[\s\S]*?\n/, ""), platform, "shortcuts");
      // F33: one gap between every row of a list, with or without a description
      const gaps = await p.evaluate(() => [...document.querySelectorAll(".lc-keys ul")].flatMap((ul) => {
        const li = [...ul.children].map((c) => c.getBoundingClientRect());
        return li.slice(1).map((b, i) => Math.round(b.top - li[i].bottom));
      }));
      console.log(`    b236-f33 ${platform}: gaps ${JSON.stringify([...new Set(gaps)])}`);
      if (new Set(gaps).size !== 1 || gaps[0] < 8) throw new Error(`b236-f33: uneven or tight row gaps ${JSON.stringify(gaps)}`);
    },
  });

  // F10 + F11 + F35: Settings > Attention - the mute shortcut is a key chip beside its label, and the
  // Sound section closes with the divider every other section break has
  await step(`236-copy-settings-attention-${platform}-dark`, {
    ...plat,
    drive: async (p) => {
      await p.keyboard.press("Control+Comma");
      await settle(p, 400);
      const r = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='settings-mute-sounds']");
        const chip = row?.querySelector(".lc-set-label > kbd");
        const label = row?.querySelector(".lc-set-label")?.getBoundingClientRect();
        const prev = document.querySelector("[data-testid='sound-previews']");
        return {
          chip: chip?.textContent ?? null,
          sameLine: chip && label ? Math.abs(chip.getBoundingClientRect().top - label.top) < 6 : false,
          desc: row?.querySelector(".lc-set-desc")?.textContent ?? "",
          divider: prev ? parseFloat(getComputedStyle(prev).borderBottomWidth) : 0,
        };
      });
      console.log(`    b236-f35 ${platform}: ${JSON.stringify(r)}`);
      const want = platform === "win" ? "Ctrl+Alt+M" : "⌥⌘M"; // B356: Apple's modifier order
      if (r.chip !== want || !r.sameLine) throw new Error(`b236-f35: the mute shortcut is not a ${want} chip beside its label: ${JSON.stringify(r)}`);
      if (/[⌘(]|Ctrl/.test(r.desc)) throw new Error(`b236-f35: the shortcut is still in the prose: ${r.desc}`);
      if (!(r.divider >= 1)) throw new Error("b236-f35: no divider before the Desktop section");
      const text = await dialogText(p);
      noStaleNames(text, "attention");
      oneNotation(text, platform, "attention");
    },
  });

  // F10 + F12 + F36: Settings > Interface - the nav line, the HUD's chip, the sidebar's name
  await step(`236-copy-settings-interface-${platform}-dark`, {
    ...plat,
    drive: async (p) => {
      await p.keyboard.press("Control+Comma");
      await settle(p, 400);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Interface" }).first().click();
      await settle(p, 300);
      const text = await dialogText(p);
      if (!/Motion, gauges, diagnostics/.test(text)) throw new Error("b236-f36: the Interface nav line still names sounds");
      noStaleNames(text, "interface");
      oneNotation(text, platform, "interface");
      const hud = await p.evaluate(() => [...document.querySelectorAll(".lc-set-label")].find((l) => /Performance HUD/.test(l.textContent ?? ""))?.querySelector("kbd")?.textContent ?? null);
      const want = platform === "win" ? "Ctrl+Shift+P" : "⇧⌘P";
      if (hud !== want) throw new Error(`b236-f10: the Performance HUD's shortcut is not a ${want} chip: ${hud}`);
    },
  });
}

// F34: palette rows show the category only; the project list has its own icon
for (const theme of ["dark", "light"]) {
  await step(`236-copy-palette-${theme}`, {
    theme,
    drive: async (p) => {
      await p.keyboard.press("Control+k");
      await settle(p, 400);
      const r = await p.evaluate(() => {
        const rows = [...document.querySelectorAll(".lc-palette-row")];
        const icon = (re) => rows.find((x) => re.test(x.textContent ?? ""))?.querySelector("svg")?.getAttribute("class") ?? null;
        return {
          kinds: rows.map((x) => x.querySelector(".kind")?.textContent ?? ""),
          settings: icon(/^Open settings/),
          list: icon(/Open the project list/),
        };
      });
      console.log(`    b236-f34 ${theme}: ${JSON.stringify(r)}`);
      if (r.kinds.some((k) => /action ·/.test(k))) throw new Error(`b236-f34: a row still says "action ·": ${JSON.stringify(r.kinds)}`);
      if (!r.list || r.list === r.settings) throw new Error(`b236-f34: the project list shares the settings icon: ${JSON.stringify(r)}`);
    },
  });
}

// F11: the first-run steps point to the sidebar, not a top bar
await step("236-copy-first-run-steps-dark", {
  extraInit: `window.__mockAgents = [];`,
  drive: async (p) => {
    await settle(p, 600);
    await mustSee(p, "[data-testid='first-run-steps']", "the three steps");
    const text = await p.evaluate(() => document.querySelector("[data-testid='first-run-steps']")?.innerText ?? "");
    noStaleNames(text, "first-run steps");
    if (!/the sidebar shows which one is\s+waiting/.test(text)) throw new Error(`b236-f11: step 3: ${text}`);
  },
});

// F37 (+ F12): the remove-project confirm has a title; the body is the reassurance only
await step("236-copy-remove-confirm-light", {
  theme: "light",
  width: 1100,
  drive: async (p) => {
    await settle(p, 400);
    await ensureSidebar(p);
    await p.locator("[data-testid='project-row']").first().click({ button: "right" });
    await settle(p, 300);
    await p.locator("[data-testid='project-menu-remove']").click();
    await settle(p, 400);
    const r = await p.evaluate(() => ({
      title: document.querySelector("[data-testid='confirm-title']")?.textContent ?? null,
      body: document.querySelector("[data-testid='confirm-title'] ~ .lc-dialog-text")?.textContent ?? null,
    }));
    console.log(`    b236-f37: ${JSON.stringify(r)}`);
    if (!/^Remove \S+ from the list\?$/.test(r.title ?? "")) throw new Error(`b236-f37: no title on the remove confirm: ${JSON.stringify(r)}`);
    if (!r.body || /\?/.test(r.body)) throw new Error(`b236-f37: the body still asks the question: ${r.body}`);
    noStaleNames(await dialogText(p), "remove confirm");
  },
});

// F38: a failed window capture is said in a user's words (the gate's mock fails every capture)
await step("236-copy-report-capture-dark", {
  width: 1100,
  drive: async (p) => {
    await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
    await settle(p, 600);
    await mustSee(p, "[data-testid='report-capture-error']", "the capture failure line");
    const line = await p.evaluate(() => document.querySelector("[data-testid='report-capture-error']")?.textContent ?? "");
    console.log(`    b236-f38: ${line}`);
    if (line !== "Couldn't capture the window. Paste or choose an image, or save without one.") throw new Error(`b236-f38: the capture line: ${line}`);
  },
});

// F26 (+ F5): Recent writes ages in the one compact format, and its hyphenated titles draw plain
// (the times are computed in the page when the state runs - read at import, a full gate ran this
// state minutes later and saw "17m", not "7m")
await step("236-copy-resume-list-dark", {
  extraInit: `window.__mockResumables = [
    { uuid: "0c1f4b2a-1111-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 420, preview: "Build a merge-recover runbook", ai_title: "Merge-recover runbook", message_count: 42 },
    { uuid: "0c1f4b2a-2222-4c1d-9e0a-bbbbbbbbbbbb", cwd: "projects/beta", mtime: Math.floor(Date.now() / 1000) - 7200, preview: "Review the week", ai_title: "Weekly review", message_count: 17 },
    { uuid: "0c1f4b2a-3333-4c1d-9e0a-cccccccccccc", cwd: "projects/beta", mtime: Math.floor(Date.now() / 1000) - 90000, preview: "fix: cache-miss badge flickers on resume", ai_title: "", message_count: 5 },
  ];`,
  drive: async (p) => {
    await openRecent(p);
    const text = await p.evaluate(() => document.querySelector("[data-testid='recent-all-dialog']").innerText);
    if (/\b\d+ (min|h|d)\b/.test(text)) throw new Error(`b236-f26: a spaced relative time on screen: ${text.match(/\b\d+ (min|h|d)\b/)[0]}`);
    if (!/\b7m\b/.test(text) || !/\b2h\b/.test(text)) throw new Error("b236-f26: the recent list's compact ages are not on screen");
    await hyphenIsPlain(p, "body", "resume list");
  },
});
