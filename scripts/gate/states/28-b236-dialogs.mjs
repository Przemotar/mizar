// Gate states: B236 batch 3 - dialogs and popovers (docs/redesign/b236/BUILD.md, findings F9, F17,
// F18, F20, F27, F29, F39). Each check fails on the render before its fix (F39 excepted: see there).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, dialogAtRest } from "../helpers.mjs";

const fail = (f, what, data) => {
  throw new Error(`b236-${f}: ${what}: ${JSON.stringify(data)}`);
};

// ---------------------------------------------------------------- F9: no line sliced at a footer
// A scrolling body above a footer fades its last visible line out (a mask over the bottom edge),
// and only while there is more to scroll to: at the end of the scroll, or when it does not scroll,
// nothing fades. Measured: the mask the body computes at the top and at the end of its scroll.
const FADE_PROBE = `window.__b236Fade = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const read = () => {
    const cs = getComputedStyle(el);
    return (cs.maskImage || cs.webkitMaskImage || "none");
  };
  const top = read();
  const scrolls = el.scrollHeight > el.clientHeight + 1;
  return { scrolls, top };
};
window.__b236FadeAtEnd = (sel) => {
  const el = document.querySelector(sel);
  el.scrollTop = el.scrollHeight;
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const cs = getComputedStyle(el);
    r(cs.maskImage || cs.webkitMaskImage || "none");
  })));
};
window.__b236FadeBack = (sel) => { const el = document.querySelector(sel); el.scrollTop = 0; };`;

/** A mask that hides something: a gradient whose last stop is transparent and whose fade has length. */
const fades = (mask) => /linear-gradient/.test(mask ?? "") && !/calc\(100% - 0px\)|rgb\(0, 0, 0\) 100%/.test(mask ?? "");

const fadeCheck = async (p, sel, label) => {
  const g = await p.evaluate((s) => window.__b236Fade(s), sel);
  if (!g) fail("f9", `no ${label}`, sel);
  const end = await p.evaluate((s) => window.__b236FadeAtEnd(s), sel);
  await p.evaluate((s) => window.__b236FadeBack(s), sel);
  await settle(p, 200);
  console.log(`    b236-f9 ${label}: ${JSON.stringify({ ...g, end })}`);
  if (!g.scrolls) fail("f9", `the ${label} does not scroll in this state (the check needs it to)`, g);
  if (!fades(g.top)) fail("f9", `the ${label} ends sliced at its footer: no fade over the last line`, g);
  if (fades(end)) fail("f9", `the ${label} still fades its last line at the end of the scroll`, { end });
};

for (const theme of ["dark", "light"]) {
  await step(`236-f9-shortcuts-${theme}`, {
    theme,
    extraInit: FADE_PROBE,
    drive: async (p) => {
      await p.keyboard.press("Shift+Slash");
      await dialogAtRest(p);
      await settle(p, 400);
      await fadeCheck(p, ".lc-keys", "Keyboard shortcuts list");
    },
  });
}

// B264: the Interface page lost five rows, so it scrolls only in a shorter window now.
await step("236-f9-settings-interface-dark", {
  height: 560,
  extraInit: FADE_PROBE,
  drive: async (p) => {
    await p.keyboard.press("Control+Comma");
    await dialogAtRest(p);
    await settle(p, 400);
    await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Interface" }).first().click();
    await settle(p, 300);
    await fadeCheck(p, ".lc-set-page", "Settings page");
  },
});

// ---------------------------------------------------------------- F39: the dialog panel is opaque
// The critic's 04-shortcuts / 05-settings shots showed the empty state through the panel. A capture
// artefact, not the app: the dialog arrives a moment after the key (its chunk loads), and the fixed
// 400 ms settle ended inside its 120 ms rise (measured before the fix: lc-rise still running, the
// panel at opacity 0.92-0.99). Fixed in the states (dialogAtRest), not in the app. Measured here at
// rest: no enter animation runs, nothing on the panel's chain is translucent, its ground is opaque.
for (const [name, key] of [["shortcuts", "Shift+Slash"], ["settings", "Control+Comma"]]) {
  await step(`236-f39-${name}-opaque-dark`, {
    drive: async (p) => {
      await p.keyboard.press(key);
      await dialogAtRest(p);
      await settle(p, 400);
      const g = await p.evaluate(() => {
        const d = document.querySelector(".lc-dialog");
        if (!d) return null;
        const chain = [];
        for (let el = d; el && el !== document.body; el = el.parentElement) {
          const o = getComputedStyle(el).opacity;
          if (o !== "1") chain.push(`${el.className}: ${o}`);
        }
        return {
          running: d.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.animationName ?? "?"),
          translucent: chain,
          bg: getComputedStyle(d).backgroundColor,
        };
      });
      console.log(`    b236-f39 ${name}: ${JSON.stringify(g)}`);
      if (!g) fail("f39", "no dialog", name);
      if (g.running.length || g.translucent.length) fail("f39", "the panel is still fading at rest", g);
      if (/transparent|\/\s*0?\.\d|rgba\([^)]*,\s*0?\.\d+\)/.test(g.bg)) fail("f39", "the panel's ground is not opaque", g);
    },
  });
}

// ---------------------------------------------------------------- F17 / F18: Claude Code configuration
// The 183-b171-2-cc-inspector drive (/permissions in alpha's composer). F17: when the settings
// cannot be read the screen names the files, the reason and the next step; when none exists it
// says so and where Claude Code looks. F18: the footer is one row (no Close beside the ×), the title
// has the dialog title's weight, the tabs the Settings dialog's segment size.
const sendInComposer = async (p, text) => {
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await settle(p, 200);
  await p.keyboard.press("Enter");
  await settle(p, 600);
};

const PERMS = (answer) => `(() => { const orig = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (cmd, args) => cmd === "cc_permissions" ? ${answer} : orig(cmd, args); })();`;

for (const [name, theme, answer, want] of [
  ["unreadable", "light", `Promise.reject("Permission denied (os error 13)")`, /Permission denied/],
  ["unreadable", "dark", `Promise.reject("Permission denied (os error 13)")`, /Permission denied/],
  ["none", "light", `Promise.resolve({ default_mode: null, default_mode_source: null, entries: [], sources_read: [] })`, /No settings file/],
]) {
  await step(`236-f17-cc-inspector-${name}-${theme}`, {
    theme,
    width: 1512,
    height: 949,
    extraInit: PERMS(answer),
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await sendInComposer(p, "/permissions");
      await mustSee(p, "[data-testid='cc-inspector']", "the Claude Code configuration dialog");
      await dialogAtRest(p);
      await settle(p, 300);
      const g = await p.evaluate(() => {
        const d = document.querySelector("[data-testid='cc-inspector']");
        const body = d.querySelector("[data-testid='cc-inspector-body']")?.textContent ?? "";
        const acts = d.querySelector(".lc-dialog-actions");
        const btns = [...(acts?.querySelectorAll("button") ?? [])];
        const title = d.querySelector(".lc-dialog-title");
        const tab = d.querySelector("[data-testid='cc-inspector-tab-config']");
        return {
          body,
          buttons: btns.map((b) => b.textContent.trim()),
          // children on one row: each one's vertical span overlaps the first one's
          rows: (() => { const k = [...(acts?.children ?? [])].map((c) => c.getBoundingClientRect()); return k.length ? 1 + k.filter((r) => r.top >= k[0].bottom - 1 || r.bottom <= k[0].top + 1).length : 0; })(),
          titleWeight: title ? getComputedStyle(title).fontWeight : null,
          tab: tab ? { size: getComputedStyle(tab).fontSize, h: Math.round(tab.getBoundingClientRect().height) } : null,
        };
      });
      console.log(`    b236-f17/18 ${name} ${theme}: ${JSON.stringify(g)}`);
      // F17
      if (!/settings\.json/.test(g.body) || !/\/permissions/.test(g.body)) fail("f17", "the message names no file or no next step", g.body);
      if (!want.test(g.body)) fail("f17", "the message does not say what went wrong", g.body);
      // F18
      if (g.buttons.includes("Close")) fail("f18", "a Close button repeats the ×", g.buttons);
      if (g.rows !== 1) fail("f18", "the footer takes more than one row", g);
      if (Number(g.titleWeight) < 590) fail("f18", "the title is lighter than the dialog title", g);
      if (!g.tab || parseFloat(g.tab.size) < 12 || g.tab.h < 26) fail("f18", "the tabs are smaller than the Settings segments", g.tab);
    },
  });
}

// ---------------------------------------------------------------- F20: the palette's search field
// The 03-palette / 19-palette drive (Ctrl+K on the empty window). The field is one well (B188: a
// well for every field) that holds the search icon, the text and the Esc chip: the text starts 10+
// px inside the well's left edge, and the well reaches the chip (the chip sits inside it).
for (const theme of ["dark", "light"]) {
  await step(`236-f20-palette-field-${theme}`, {
    theme,
    drive: async (p) => {
      await p.keyboard.press("Control+k");
      await dialogAtRest(p);
      await settle(p, 300);
      const g = await p.evaluate(() => {
        const input = document.querySelector(".lc-palette-input");
        const kbd = input?.closest(".lc-dialog-head")?.querySelector("kbd");
        // the element that draws the well: the input itself or the nearest ancestor with a fill
        let well = input;
        while (well && getComputedStyle(well).backgroundColor === "rgba(0, 0, 0, 0)" && !well.classList.contains("lc-dialog")) well = well.parentElement;
        const w = well?.getBoundingClientRect();
        const i = input?.getBoundingClientRect();
        const k = kbd?.getBoundingClientRect();
        const pad = input ? parseFloat(getComputedStyle(input).paddingLeft) : 0;
        return {
          well: well?.className ?? null,
          textInset: w && i ? Math.round(i.left + pad - w.left) : null,
          kbdInside: Boolean(w && k && k.left >= w.left && k.right <= w.right + 0.5 && k.top >= w.top && k.bottom <= w.bottom + 0.5),
        };
      });
      console.log(`    b236-f20 ${theme}: ${JSON.stringify(g)}`);
      if (!g.well || /lc-dialog(\s|$)/.test(g.well)) fail("f20", "the search field draws no well", g);
      if (g.textInset === null || g.textInset < 10) fail("f20", "the text touches the well's left edge", g);
      if (!g.kbdInside) fail("f20", "the well stops short of the Esc chip", g);
    },
  });
}

// ---------------------------------------------------------------- F27: the rebuild-failed popover
// The 165c-b143-rebuild-failed drive. The error's command is inline code without its backticks, the
// headline is one line, and the subtitle separates the newest commit's hash from its message.
for (const theme of ["dark", "light"]) {
  await step(`236-f27-rebuild-failed-${theme}`, {
    theme,
    extraInit: `window.__mockFreshness = { status: "stale", commits_behind: 3, recent: ["910f742 sidebar: a code comment was drawn as text", "422ec30 rebuild: a renamed product installs", "abc5db6 rebuild: no signing key needed"] };
window.__mockRebuildFails = true;`,
    drive: async (p) => {
      await settle(p, 800);
      await p.locator("[data-testid='update-chip']").first().click();
      await settle(p, 400);
      await p.getByRole("button", { name: "Rebuild & update" }).click();
      await settle(p, 600);
      await mustSee(p, ".lc-rebuild-why", "the failure");
      const g = await p.evaluate(() => {
        const why = document.querySelector(".lc-rebuild-why");
        const title = why.querySelector(".title");
        const err = why.querySelector(".lc-rebuild-error");
        const lh = parseFloat(getComputedStyle(title).lineHeight);
        return {
          title: title.textContent,
          titleLines: Math.round(title.getBoundingClientRect().height / lh),
          error: err?.textContent ?? null,
          code: [...(err?.querySelectorAll("code") ?? [])].map((c) => c.textContent),
          sub: document.querySelector(".lc-rebuild-sub")?.textContent ?? null,
        };
      });
      console.log(`    b236-f27 ${theme}: ${JSON.stringify(g)}`);
      if (!/signing key/.test(g.title)) fail("f27", "the headline lost its cause", g);
      if (g.titleLines !== 1) fail("f27", "the headline wraps", g);
      if (/`/.test(g.error ?? "`")) fail("f27", "raw backticks in the error", g);
      if (!g.code.includes("pnpm tauri build --bundles app")) fail("f27", "the command is not inline code", g);
      if (!/910f742 · sidebar: a code comment/.test(g.sub ?? "")) fail("f27", "the hash runs into the commit message", g);
    },
  });
}

// ---------------------------------------------------------------- F29: the "New sessions" options
// The 177-b155-2-sidebar-add-popover / 145-b112-launch-options drive (the sidebar's + popover).
// Open: plain labels, every chip drawn alike (one pill each, the same height and radius; the
// prompt's menu caret inside its pill, no divider), still one line (his B20 / T1877 pick) inside
// the popover. Folded: the summary never cuts a word - it fits, or drops whole parts behind "…".
const LAUNCH = (opts, open) => `window.localStorage.setItem("cl.launchOptions.v1", ${JSON.stringify(JSON.stringify(opts))});
${open ? `window.localStorage.setItem("cl-launch-options-open-v1", "true");` : ""}`;
const ALL_ON = { dangerouslySkipPermissions: true, customSystemPrompt: true, customSystemPromptPath: "/mock/prompts/review.md", customSystemPromptMode: "append", startInWorktree: true };

for (const [name, theme, opts, open, want] of [
  ["open", "dark", {}, true, ["Permissions: project", "System prompt: default", "Worktree: off"]],
  ["open", "light", {}, true, ["Permissions: project", "System prompt: default", "Worktree: off"]],
  ["open-all-on", "dark", ALL_ON, true, ["Permissions: SKIP", "System prompt: append", "Worktree: on"]],
  ["folded", "dark", {}, false, null],
  ["folded-all-on", "dark", ALL_ON, false, null],
]) {
  await step(`236-f29-launch-options-${name}-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: LAUNCH(opts, open),
    drive: async (p) => {
      await settle(p, 400);
      await p.locator("[data-testid='projects-add']").click();
      await settle(p, 400);
      if (open) {
        await mustSee(p, "[data-testid='dsp-chip']", "the permissions option");
        const g = await p.evaluate(() => {
          const pop = document.querySelector("[data-testid='projects-add-popover']").getBoundingClientRect();
          const pills = [...document.querySelectorAll("[data-testid='launch-chips'] [data-launch-chip]")];
          const r = pills.map((c) => c.getBoundingClientRect());
          const cs = pills.map((c) => getComputedStyle(c));
          const divider = document.querySelector("[aria-label='System prompt menu']");
          return {
            text: ["dsp-chip", "csp-chip", "worktree-chip"].map((t) => document.querySelector(`[data-testid='${t}']`)?.textContent ?? null),
            pills: pills.length,
            heights: [...new Set(r.map((b) => Math.round(b.height)))],
            radii: [...new Set(cs.map((s) => s.borderTopLeftRadius))],
            borders: [...new Set(cs.map((s) => s.borderTopWidth))],
            rows: [...new Set(r.map((b) => Math.round(b.top)))].length,
            right: Math.round(Math.max(...r.map((b) => b.right))),
            popRight: Math.round(pop.right),
            caretDivider: divider ? getComputedStyle(divider).borderLeftWidth : null,
          };
        });
        console.log(`    b236-f29 ${name} ${theme}: ${JSON.stringify(g)}`);
        if (JSON.stringify(g.text) !== JSON.stringify(want)) fail("f29", "the chips are not plain labels", g.text);
        if (g.pills !== 3 || g.heights.length !== 1 || g.radii.length !== 1 || g.borders.length !== 1) fail("f29", "the chips are not drawn alike", g);
        if (g.caretDivider && g.caretDivider !== "0px") fail("f29", "the prompt chip still splits off its caret", g);
        if (g.rows !== 1) fail("f29", "the chips take more than one line", g);
        if (g.right > g.popRight - 4) fail("f29", "a chip runs out of the popover", g);
        return;
      }
      await mustSee(p, "[data-testid='launch-chips-folded']", "the folded launch options");
      const g = await p.evaluate(() => {
        const line = document.querySelector("[data-testid='launch-chips-folded'] [data-summary]");
        const shown = [...line.querySelectorAll("[data-part]")].filter((s) => getComputedStyle(s).display !== "none").map((s) => s.textContent);
        return {
          text: line.textContent,
          visible: line.innerText,
          shown,
          clipped: line.scrollWidth > line.clientWidth + 1,
          ellipsis: getComputedStyle(line).textOverflow,
        };
      });
      console.log(`    b236-f29 ${name} ${theme}: ${JSON.stringify(g)}`);
      if (g.clipped) fail("f29", "the folded summary is cut mid-word", g);
      if (name === "folded" && !/^New sessions: default settings$/.test(g.visible.trim())) fail("f29", "the defaults are not said in plain words", g);
      if (name === "folded-all-on" && !/skip permissions/.test(g.visible)) fail("f29", "the folded summary hides the first value", g);
    },
  });
}
