// Gate states: the report dialog and its captures, the waiting room.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo } from "../fixtures.mjs";
import { step, ensureSidebar, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, dockFits } from "../helpers.mjs";

// R36 / R56: the report dialog - its button says what it does ("Save", a local file) and
// the intro says where it goes. Opened from the sidebar's flag button; both themes.
for (const theme of ["dark", "light"]) {
  await step(`76-r36-report-dialog-${theme}`, {
    theme,
    width: 1100,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='report-words']", "the report dialog");
      await p.locator("[data-testid='report-words']").fill("The footer wrapped onto two rows after the update.");
      const label = (await p.locator("[data-testid='report-send']").innerText()).trim();
      if (label !== "Save") throw new Error(`r36: the button says "${label}"`);
      await mustSeeText(p, "working on Mizar can read it", "who reads the saved report");
    },
  });
}

// B142 (owner 2026-10-13): the first freshness check failed and the corner showed nothing. A failed
// check is a `?` with its reason in the tooltip; the top bar no longer draws a ✓ for it.
for (const theme of ["dark", "light"]) {
  await step(`173-b142-freshness-failed-${theme}`, {
    theme,
    width: 1512,
    height: 854,
    extraInit: `window.__mockFreshnessError = "launcher source dir is not inside a git checkout";`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 400);
      // B236 (F19): the "?" is a chip in words now; its tooltip still says why
      await mustSee(p, "[data-testid='build-unknown']", "the chip for a failed check");
      const title = await p.locator("[data-testid='build-unknown']").getAttribute("title");
      if (!/not inside a git checkout/.test(title ?? "")) throw new Error(`b142: the chip does not say why: ${title}`);
      if (await p.locator("[data-testid='build-current']").count()) throw new Error("b142: a ✓ for a check that failed");
    },
  });
}

// B145 (report 2026-10-13 10:07): on macOS the capture can be refused; the dialog used to print the
// raw refusal (a code, a path, a doubled period). One plain sentence now; his Mac window, both themes.
for (const theme of ["dark", "light"]) {
  await step(`172-b145-report-capture-refused-${theme}`, {
    theme,
    width: 1512,
    height: 854,
    extraInit: `window.__mockCaptureError = "SCREEN_RECORDING_DENIED: this binary holds no Screen Recording permission, and asking for it would interrupt the user. Grant it once in System Settings. \`/ui/health\` reports the state.";`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='report-capture-error']", "the capture line");
      const text = await p.locator("[data-testid='report-dialog']").innerText();
      const dev = text.match(/SCREEN_RECORDING|binary|\/ui\/|[^.]\.\.(?!\.)/);
      if (dev) throw new Error(`b145: developer text in the dialog: "${dev[0]}" in ${JSON.stringify(text.slice(Math.max(0, dev.index - 60), dev.index + 60))}`);
      await mustSeeText(p, "the system did not allow it", "the plain reason");
    },
  });
}

// B111 (owner 2026-10-09: "in production it should go to GitHub"): an INSTALLED copy's report
// dialog does not promise a maintainer session reading its folder. With the public repository set
// (release.config.json, with the name) the saved report also offers the prefilled GitHub issue;
// until then the copy only says where the file is. Dark, narrow.
await step("143-b111-report-installed-copy-dark", {
  width: 900,
  extraInit: `window.__mockInstalledCopy = true;`,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
    await settle(p, 700);
    await mustSee(p, "[data-testid='report-words']", "the report dialog");
    await p.locator("[data-testid='report-words']").fill("The pane froze after a resume.");
    const intro = await p.locator("[data-testid='report-dialog']").innerText();
    if (/maintainer session/.test(intro)) throw new Error("b111: an installed copy's dialog promises a maintainer session");
    if (!/AppData/.test(intro)) throw new Error("b111: the dialog does not say where the file goes");
  },
});

// B81 (owner request 2026-10-07): the report dialog's clip - "Record the next 5 s", then the clip
// under the screenshot section with its checkbox, above the folder line. Wide dark, narrow light.
for (const [theme, width] of [["dark", 1440], ["light", 700]]) {
  await step(`131-b81-report-clip-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='report-record-clip']", "the record-a-clip button");
      await p.locator("[data-testid='report-words']").fill("The background row blinks on and off.");
      await p.locator("[data-testid='report-record-clip']").click();
      await p.waitForSelector("[data-testid='report-clip-preview']", { timeout: 9000 });
      await settle(p, 800); // the dialog comes back with its entrance animation
      await mustSee(p, "[data-testid='report-clip-preview']", "the clip preview");
      const label = (await p.locator("[data-testid='report-record-clip']").innerText()).trim();
      if (!label.startsWith("Record again")) throw new Error(`b81: the button says "${label}"`);
    },
  });
}

// B59 (owner report 2026-10-05 16:07): two panes; beta was opened last (so it is "active"), he
// works in alpha's conversation and opens the report from the flag. The dialog names alpha.
for (const [theme, width] of [["dark", 1440], ["light", 1100]]) {
  await step(`119-b59-report-names-pressed-pane-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      await spawnAgent(p, "beta");
      await settle(p, 600);
      const panes = p.locator("[data-pane-tab]");
      if ((await panes.count()) < 2) throw new Error("b59: setup - two panes did not open");
      // alpha's pane (opened first), pressed inside its conversation
      await panes.nth(0).locator("[data-testid='transcript'], .lc-pane-split").first().click({ position: { x: 40, y: 40 }, force: true });
      await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='report-pane']", "the pane the report is about");
      const named = (await p.locator("[data-testid='report-pane']").innerText()).trim();
      if (!/alpha/i.test(named) || /beta/i.test(named)) throw new Error(`b59: the report names "${named}", not alpha (the pane pressed in)`);
    },
  });
}

// R56 (rest): the report dialog with the owner's OWN image pasted (Ctrl+V). The paste is a real
// ClipboardEvent carrying a PNG file, as Windows' clipboard hands one to WebView2. Both themes.
// B607 (his pick, variant A, the thumbnail strip): the window capture worked (a drawn stand-in),
// so the pasted image is ADDED: two numbered thumbnails under the big preview, the pasted one
// picked; dark also opens the Add tile's menu (Capture the window again / Choose images).
const CAPTURE = `window.__mockCapture = () => {
  const c = document.createElement("canvas");
  c.width = 1400; c.height = 800;
  const g = c.getContext("2d");
  g.fillStyle = "#16171b"; g.fillRect(0, 0, 1400, 800);
  g.fillStyle = "#202126"; g.fillRect(0, 0, 1400, 28); g.fillRect(0, 28, 220, 772);
  g.fillStyle = "#33343b"; for (let i = 0; i < 6; i++) g.fillRect(16, 60 + i * 30, 120 + (i % 3) * 30, 10);
  for (let k = 0; k < 2; k++) { g.strokeStyle = "#33343b"; g.strokeRect(232 + k * 584, 40, 572, 748); g.fillStyle = "#2a2b31"; for (let i = 0; i < 14; i++) g.fillRect(252 + k * 584, 80 + i * 26, 200 + ((i * 37) % 300), 10); }
  return new Promise((r) => c.toBlob((b) => b.arrayBuffer().then(r), "image/png"));
};`;
for (const theme of ["dark", "light"]) {
  await step(`94-r56-report-pasted-image-${theme}`, {
    theme,
    width: 1100,
    height: 1000,
    extraInit: CAPTURE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await ensureSidebar(p);
    await p.locator("[data-testid='app-bar-report']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='report-words']", "the report dialog");
      await p.locator("[data-testid='report-words']").fill("The pane footer is cut off - see the pasted screenshot.");
      await p.evaluate(async () => {
        const c = document.createElement("canvas");
        c.width = 800; c.height = 450;
        const g = c.getContext("2d");
        g.fillStyle = "#1d2330"; g.fillRect(0, 0, 800, 450);
        g.fillStyle = "#e0a030"; g.fillRect(40, 380, 720, 40);
        g.fillStyle = "#3a4458"; for (let i = 0; i < 8; i++) g.fillRect(40, 40 + i * 40, 300 + (i % 3) * 120, 18);
        const blob = await new Promise((r) => c.toBlob(r, "image/png"));
        const dt = new DataTransfer();
        dt.items.add(new File([blob], "clipboard.png", { type: "image/png" }));
        document.querySelector("[data-testid='report-words']").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await settle(p, 700);
      await mustSee(p, "[data-testid='report-preview']", "the pasted image's preview");
      const alt = await p.locator("[data-testid='report-preview']").getAttribute("alt");
      if (alt !== "Your attached image") throw new Error(`r56: the preview is not the pasted image: ${alt}`);
      const words = await p.locator("[data-testid='report-words']").inputValue();
      if (!/pasted screenshot/.test(words)) throw new Error("r56: the paste changed the typed words");
      // B607: two thumbnails, numbered 1 and 2, the second picked; nothing runs past the dialog
      const strip = await p.evaluate(() => {
        const thumbs = [...document.querySelectorAll("[data-testid='report-shot']")];
        const body = document.querySelector("[data-testid='report-dialog'] .lc-dialog-body");
        return {
          n: thumbs.length,
          nums: thumbs.map((t) => t.querySelector(".lc-rs-num")?.textContent),
          picked: thumbs.findIndex((t) => t.getAttribute("data-selected") === "1"),
          count: document.querySelector("[data-testid='report-shot-count']")?.textContent,
          over: body ? body.scrollWidth > body.clientWidth + 1 : null,
        };
      });
      console.log(`    b607 ${theme}: ${JSON.stringify(strip)}`);
      if (strip.n !== 2 || strip.nums.join() !== "1,2" || strip.picked !== 1 || strip.count !== "2 attached" || strip.over) throw new Error(`b607: the strip ${JSON.stringify(strip)}`);
      if (theme === "dark") {
        await p.locator("[data-testid='report-shot-add']").click();
        await settle(p, 300);
        await mustSee(p, "[data-testid='report-capture-again']", "the Add menu's Capture the window again");
        await mustSee(p, "[data-testid='report-choose-image']", "the Add menu's Choose images");
      }
    },
  });
}

// Point 7 (`34-l12-top-bar-usage-age-dark`) - RETIRED with B155 (A4, owner 2026-10-13): the top bar
// and its "Usage in top bar" copy are gone. The footer meters carry the reading; a stale reading dims
// them and the tooltip says when it was read (state 177-b155-2-sidebar-stale).

// O19 (s845) — RETIRED, not fixed: `35-l13-thinking-short-inline-dark`.
//
// It asserted L13 point 1 (a short thinking summary renders inline, with an eyebrow and no toggle).
// The owner REVERSED that rule at s845 09:44 (L15 point 8c': "drop the rule, fold it the way it used
// to be"), so `thinking-inline` and `thinking-eyebrow` no longer exist by design - the state was
// asserting a contract the product no longer has. The reversal itself is pinned by
// `src/components/__tests__/ThinkingShortInline.s844.test.tsx`, and the folded thinking row is still
// photographed by states 06/07/41. KNOWN_ISSUES O19 carries the verdict.

// L13 point 2 / T1756 — the waiting room: two parked thoughts, the chip and the list with its three
// row actions. Parked through the real shortcut, so the state is the feature, not a fixture.
await step("36-l13-waiting-room-dark", {
  drive: async (p) => {
    await spawnAndStream([
      { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      { type: "assistant", message: { id: "l13_w1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Working on the card - I will report when the gates are green." }] } },
    ], sid)(p);
    const box = p.locator("[data-testid='composer']").first();
    await box.click({ force: true });
    await box.fill("check whether the nightly run still writes the old receipts file");
    await p.keyboard.press("Meta+Shift+Enter");
    await settle(p, 200);
    await box.fill("idea: the strip could show the worker's last card, not its spawn description");
    await p.keyboard.press("Meta+Shift+Enter");
    await settle(p, 300);
    // owner pick D (2026-11-20): two parked rows, no count chip; each row led by the pause mark; the
    // first row hovered so the shot shows its Send / Edit / Delete, the second shows them hidden
    await mustSee(p, "[data-testid='waiting-room-list']", "the waiting-room list (L13 point 2)");
    if (await p.locator("[data-testid='waiting-room-chip']").count()) throw new Error("pick D: a count chip over two parked rows");
    if ((await p.locator("[data-testid='waiting-room-item'] [aria-label='Parked']").count()) !== 2) throw new Error("pick D: a parked row without its pause mark");
    await p.locator("[data-testid='waiting-room-item']").first().hover();
    await settle(p, 250);
    const acts = await p.evaluate(() => [...document.querySelectorAll("[data-testid='waiting-room-item'] .lc-wait-acts")].map((e) => getComputedStyle(e).display));
    if (acts[0] !== "flex" || acts[1] !== "none") throw new Error(`pick D: the row actions should show on hover only: ${JSON.stringify(acts)}`);
    // B911: they are rows of the bottom panel, which counts them; nothing else runs
    const g = await dockFits(p, "pick D");
    if (g.sum !== "2 messages wait" || g.live || g.rows.map((r) => r.is).join() !== "parked,parked") throw new Error(`pick D: the panel: ${JSON.stringify(g)}`);
  },
});

// Owner pick D: three parked messages fold behind one "3 parked" row (opened for the shot).
for (const theme of ["dark", "light"]) {
  await step(`36-d-waiting-room-fold-${theme}`, {
    theme,
    width: 900,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
        { type: "assistant", message: { id: "l13_w2", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Running the export check now." }] } },
      ], sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      for (const t of ["check the clean-clone run before the RC", "remind me to answer about the dates", "and the demo GIF after the picks"]) {
        await box.fill(t);
        await p.keyboard.press("Meta+Shift+Enter");
        await settle(p, 200);
      }
      const fold = (await p.locator("[data-testid='waiting-room-chip']").first().innerText()).trim();
      if (!/^3 parked/.test(fold)) throw new Error(`pick D: the fold row reads "${fold}"`);
      if (!(await p.locator("[data-testid='waiting-room-item']").count())) await p.locator("[data-testid='waiting-room-chip']").click();
      await settle(p, 200);
      if ((await p.locator("[data-testid='waiting-room-item']").count()) !== 3) throw new Error("pick D: the fold row did not open the three rows");
      const g = await dockFits(p, "pick D fold");
      if (g.sum !== "3 messages wait") throw new Error(`pick D: the panel says "${g.sum}"`);
    },
  });
}

// B609 (report 2026-11-24-1502): the window's view crashed and came back. A row under the top bar
// says so once, over open panes (Windows: the caption buttons sit on the row, as with B211's
// banner); "Report a problem" opens the report with the words filled in and the row goes.
const CRASH = `window.__mockCrashNote = { at: new Date(Date.now() - 120000).toISOString(), failure: "renderer", action: "reload" };`;
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`176-b609-crash-row-${theme}-${platform}`, {
    theme,
    platform,
    width: 1440,
    extraInit: CRASH,
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      await spawnAgent(p, "beta");
      await settle(p, 800);
      await mustSee(p, "[data-testid='crash-recovered-banner']", "the crash row");
      const g = await p.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom), sw: el.scrollWidth, cw: el.clientWidth }; };
        const row = document.querySelector("[data-testid='crash-recovered-banner']");
        const cap = document.querySelector(".lc-caption-btns");
        const corner = document.querySelector(".lc-pane[data-corner~='tr']");
        return { row: r(row), text: row.textContent, cap: cap ? r(cap) : null, corner: corner ? r(corner) : null };
      });
      console.log(`    b609 row ${theme} ${platform}: ${JSON.stringify(g)}`);
      if (!/view crashed at \d\d:\d\d .*Mizar reloaded the view/.test(g.text)) throw new Error(`b609: the row says ${g.text}`);
      if (g.row.sw > g.row.cw + 1) throw new Error(`b609: the row overflows ${JSON.stringify(g.row)}`);
      if (g.corner && g.corner.t < g.row.b) throw new Error(`b609: a pane runs under the row ${JSON.stringify(g)}`);
      if (platform === "win" && g.cap && g.cap.b > g.row.b + 1) throw new Error(`b609: the caption buttons hang below the row ${JSON.stringify(g)}`);
      // B624: the crash row's button says what it reports; a freeze of the window is said once in
      // the same look under it, with how long and what it was running (both rows over the panes)
      const label = (await p.locator("[data-testid='crash-recovered-report']").innerText()).trim();
      if (label !== "Report this crash") throw new Error(`b624: the crash row's button says "${label}"`);
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("lc-view-stall", { detail: { ms: 7240, at: Date.now() - 30000, doing: "TimerHandler:setTimeout index.js" } })));
      await settle(p, 400);
      await mustSee(p, "[data-testid='stall-notice']", "the freeze row");
      const s = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='stall-notice']");
        const b = row.getBoundingClientRect();
        return { text: row.textContent, sw: row.scrollWidth, cw: row.clientWidth, right: Math.round(innerWidth - b.right), bottom: Math.round(innerHeight - b.bottom), h: Math.round(b.height) };
      });
      console.log(`    b624 freeze row ${theme} ${platform}: ${JSON.stringify(s)}`);
      if (!/Mizar froze for 7\.2 s at .* while running TimerHandler:setTimeout index\.js\. Sessions kept running\./.test(s.text)) throw new Error(`b624: the freeze row says ${s.text}`);
      if (s.sw > s.cw + 1) throw new Error(`b624: the freeze row overflows ${JSON.stringify(s)}`);
      // B929 (D0096): a small toast in the corner's stack of notices, not a bar across the window
      if (s.right !== 16 || s.bottom !== 76 || s.h > 90) throw new Error(`b929: the freeze toast sits ${JSON.stringify(s)}`);
    },
  });
}
// B742 (report 2026-11-27-1944): Report from the freeze row opens a dialog that says what froze by
// itself; the words are optional and the file is named after the freeze.
await step("178-b742-freeze-report-dark", {
  theme: "dark",
  width: 1100,
  drive: async (p) => {
    await spawnAgent(p, "alpha");
    await settle(p, 600);
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("lc-view-stall", { detail: { ms: 10240, at: Date.now() - 20000, doing: "TimerHandler:setTimeout index.js" } })));
    await settle(p, 400);
    await p.locator("[data-testid='stall-notice-report']").click();
    await settle(p, 900);
    await mustSee(p, "[data-testid='report-freeze']", "the freeze block in the report dialog");
    const t = (await p.locator("[data-testid='report-freeze']").innerText()).replace(/\s+/g, " ");
    console.log(`    b742 freeze block: ${t}`);
    if (!/froze for 10\.2 s while running TimerHandler:setTimeout index\.js/.test(t)) throw new Error(`b742: the freeze block says ${t}`);
    if ((await p.locator("[data-testid='report-words']").inputValue()) !== "") throw new Error("b742: the words were prefilled");
    if (await p.locator("[data-testid='report-send']").isDisabled()) throw new Error("b742: Save is off without words on a freeze report");
    const files = (await p.locator("[data-testid='report-files']").innerText()).trim();
    if (!/-freeze\.md/.test(files)) throw new Error(`b742: the file is named ${files}`);
  },
});
await step("177-b609-crash-report-prefilled-dark", {
  theme: "dark",
  width: 1100,
  extraInit: CRASH,
  drive: async (p) => {
    await spawnAgent(p, "alpha");
    await settle(p, 600);
    await p.locator("[data-testid='crash-recovered-report']").click();
    await settle(p, 900);
    await mustSee(p, "[data-testid='report-words']", "the report dialog");
    const words = await p.locator("[data-testid='report-words']").inputValue();
    if (!/^The window's view crashed at .*What I was doing just before:$/.test(words)) throw new Error(`b609: the report's words are "${words}"`);
    if (await p.locator("[data-testid='crash-recovered-banner']").count()) throw new Error("b609: the row stayed after Report");
  },
});
