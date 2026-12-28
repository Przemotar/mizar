// Gate states: L12 resume / subagent strip / question card, R55 asks-you, R32 banners, settings pages.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo, B30_SCREENS } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { noBareUnknown, mustSee, openRecent } from "../helpers.mjs";
import { readdirSync, readFileSync } from "node:fs";

// B599: the Claude Code version the launcher is adapted to (the manifest's), so an install reads as current.
const CC_MANIFEST_VERSION = (() => {
  const f = readdirSync("src/generated").find((n) => /^cc-capabilities\.\d.*\.json$/.test(n));
  return f ? JSON.parse(readFileSync(`src/generated/${f}`, "utf8")).ccVersion : "0.0.0";
})();

// ---------------------------------------------------------------------------------------------
// L12 (s844) — the five surfaces of launcher batch 12, each with a `mustSee` on the element it
// exists to draw. Every one of them is a state the owner photographed or asked for.
// ---------------------------------------------------------------------------------------------

/** B207: the version banner's text and Dismiss under no window control (caption buttons, the
 *  window cluster, the traffic-light zone). */
const b207BannerClear = async (p) => {
  const hit = await p.evaluate(() => {
    const banner = document.querySelector("[data-testid='cc-version-banner']");
    const parts = [banner?.querySelector("span"), banner?.querySelector("button")].filter(Boolean);
    const controls = [...document.querySelectorAll(".lc-caption-btns, .lc-shell-cluster")];
    const lights = getComputedStyle(document.documentElement).getPropertyValue("--shell-lights-w");
    const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const out = [];
    for (const part of parts) {
      const r = part.getBoundingClientRect();
      for (const c of controls) if (overlap(r, c.getBoundingClientRect())) out.push(`${part.tagName} under ${c.className}`);
      if (document.querySelector(".lc-shell[data-platform='mac'][data-sidebar='hidden']") && r.top < 40 && r.left < parseFloat(lights)) out.push(`${part.tagName} in the traffic lights`);
    }
    return out;
  });
  if (hit.length) throw new Error(`b207: the version banner sits under a window control: ${hit.join("; ")}`);
};

/** The resumed session the owner's 20:35 screenshot is about, as this gate's mocks. */
const L12_RESUME = `window.__mockResumables = [
  { uuid: "69e31a75-c390-45db-a0d9-13d810878ef0", mtime: Math.floor(Date.now()/1000) - 40, preview: "the successor run", ai_title: "Successor run s843", cwd: "projects/alpha", sessionNumber: 12 },
];
window.__mockLiveness = { live: true, kind: "tmux", detail: "A tmux session (succ-69e31a75) on socket \`claude-successor\` is running this session id (pid 574).", pid: 574, tmux_socket: "claude-successor", tmux_session: "succ-69e31a75" };
window.__mockResumeState = { last_turn_closed: true, last_entry_ts_ms: Date.now(), agent_reports: [], finished_tool_use_ids: [], effort: "medium", model: "claude-opus-5[1m]", agents: [ { agent_id: "ae7f385bc4ff922b5", tool_use_id: "toolu_l12a", agent_type: "run-worker", description: "Card I8 rules radar", model: "opus", latest_card: null } ] };`;

/** A dispatch + the card that followed it — the two facts the strip's row is built from. */
const L12_FLEET = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Agent", "SendMessage"], mcp_servers: [], plugins: [] },
  { type: "assistant", message: { id: "l12_1", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "toolu_l12a", name: "Agent", input: { subagent_type: "run-worker", description: "Card I8 rules radar", model: "opus", run_in_background: true } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_l12a", content: "Async agent launched successfully" }] } },
  { type: "assistant", message: { id: "l12_2", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "toolu_l12b", name: "SendMessage", input: { to: "ae7f385bc4ff922b5", message: "NEXT CARD - E18 (same worktree/branch/commit contract)\nthe rest of the brief" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_l12b", content: "Message queued for delivery." }] } },
];

/** Resume the mocked session THROUGH the guard popup — the click path the owner takes. */
const resumeThroughPopup = async (p) => {
  await openRecent(p);
  const row = p.locator("[data-testid='resume-row']").first();
  await row.click({ force: true });
  await settle(p, 400);
  await mustSee(p, "[data-testid='resume-takeover-dialog']", "the takeover popup (L12 point 3)");
};

// Point 3 — the confirm popup, with Attach as the default for a tmux-hosted session.
await step("30-l12-resume-takeover-dark", {
  extraInit: L12_RESUME,
  drive: async (p) => {
    await resumeThroughPopup(p);
  },
});

// Points 1 + 2 — the strip after a RESUME: the effort read back from the transcript, the row titled
// with the LATEST card. This is the screen of his 20:10 / 20:35 screenshots, fixed.
await step("31-l12-subagent-strip-resumed-dark", {
  extraInit: L12_RESUME,
  drive: async (p) => {
    await resumeThroughPopup(p);
    await p.getByText("Resume anyway", { exact: true }).click({ force: true });
    await settle(p, 700);
    for (const ev of L12_FLEET) {
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      await settle(p, 120);
    }
    await settle(p, 600);
    // T1784 (s847): the live tray and the from-disk preview are ONE panel now; the effort is the
    // row's own column (a letter) plus the row tooltip, which carries the words L12 point 1 asked
    // for ("effort: medium (inherited)" became the pure column's own sentence).
    await mustSee(p, "[data-testid='subagents-panel']", "the subagent panel (L12 points 1-2)");
    await mustSee(p, "[data-testid='panel-agent-row']", "a subagent row (L12 points 1-2)");
    // The point of the state: what that cell SAYS. `?` elsewhere on the screen (an unknown token
    // count, the help button) is not this defect, so the assertion reads the cell itself.
    const rowTitle =
      (await p.locator("[data-testid='panel-agent-row']").first().getAttribute("title")) ?? "";
    if (!/Reasoning effort |No source reported an effort/.test(rowTitle) || /\binh\b/.test(rowTitle)) {
      throw new Error(
        `the row's effort sentence is missing (L12 point 1 wanted words): ${rowTitle.slice(0, 160)}`,
      );
    }
    // s836 point Q + T1784: the task description is the ROW's tooltip, not a cell — it is the
    // longest, least scannable thing on the row. L12 point 2 is still pinned, on the tooltip.
    if (!rowTitle.includes("NEXT CARD - E18")) {
      throw new Error(
        `the row is not titled with the latest card (L12 point 2): ${rowTitle.slice(0, 200)}`,
      );
    }
  },
});

// B95 (cc-update 2.1.292): the Agent call names an effort; the subagent's row shows it as its own
// (not the parent's "~" inherited mark), and the row tooltip says it was asked for. A pane with a
// different effort of its own, so the two cannot be confused; both themes, the light one narrow.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`137-b95-subagent-asked-effort-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Agent"], mcp_servers: [], plugins: [] },
        { type: "assistant", effort: "medium", message: { id: "b95_1", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "toolu_b95", name: "Agent", input: { subagent_type: "general-purpose", description: "Scan the test logs", effort: "high", run_in_background: true } }] } },
        { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b95", content: "Async agent launched successfully" }] } },
      ], sid)(p);
      await mustSee(p, "[data-testid='panel-agent-row']", "the subagent's row");
      const cell = p.locator("[data-testid='panel-agent-effort']").first();
      await mustSee(p, "[data-testid='panel-agent-effort']", "the effort token");
      const g = { text: (await cell.innerText()).trim(), source: await cell.getAttribute("data-source"), title: (await p.locator("[data-testid='panel-agent-row']").first().getAttribute("title")) ?? "" };
      console.log(`    b95: ${JSON.stringify({ ...g, title: g.title.slice(0, 120) })}`);
      if (g.source !== "dispatch" || /~/.test(g.text) || !/high/.test(g.text)) throw new Error(`b95: the row does not show the asked effort: ${JSON.stringify(g)}`);
      if (!/asked for by the Agent call/.test(g.title)) throw new Error("b95: the row tooltip does not say the effort was asked for");
      // B100 (owner): just the model and the effort - the session's model when the dispatch named none.
      const cellText = ((await p.locator("[data-testid='panel-agent-model']").first().textContent()) ?? "").replace(/\s+/g, " ").trim();
      if (cellText !== "Fable 5 · high") throw new Error(`b100: the model cell reads "${cellText}"`);
    },
  });
}

// Point 5 — an OPEN question: the card stands where the input box was, and there is nothing to
// type into until it is answered.
await step("32-l12-question-replaces-composer-dark", {
  drive: async (p) => {
    await spawnAndStream([
      { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      { type: "assistant", message: { id: "l12_q0", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "One decision before the batch starts." }] } },
      { type: "assistant", message: { id: "l12_q1", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_l12q", name: "AskUserQuestion", input: { questions: [{ question: "Do we open lane A now?", header: "Lane", multiSelect: false, options: [{ label: "Open it", description: "the launcher batch starts now" }, { label: "Keep the pause", description: "collect observations only" }] }] } }] } },
    ], sid)(p);
    await mustSee(p, "[data-testid='composer-question-lock']", "the composer replaced by the card (L12 point 5)");
    await mustSee(p, "[data-testid='composer-auq-slot']", "the card's slot in the composer");
  },
});

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`75-b30-browse-preview-question-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      const showScreen = async (i) => {
        for (let k = 0; k < 2; k++) {
          await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B30_SCREENS[i]]);
          await settle(p, 450);
        }
      };
      await showScreen(0);
      await p.waitForSelector("[data-testid='pty-auq-card'][data-preview='1']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card'][data-preview='1']", "the question card with its preview pane");
      const card = () => p.evaluate(() => ({
        focus: [...document.querySelectorAll("[data-testid='pty-auq-option']")].findIndex((b) => b.getAttribute("data-focus") === "1"),
        preview: document.querySelector("[data-testid='pty-auq-preview']")?.textContent ?? "",
        keys: document.querySelector("[data-testid='pty-auq-keys']")?.textContent ?? "",
      }));
      const first = await card();
      if (first.focus !== 0 || !/90%/.test(first.preview)) throw new Error(`b30: the card does not open on option 1 with its preview: ${JSON.stringify(first)}`);
      if (!/click again or Enter to choose/.test(first.keys)) throw new Error(`b30: the hint does not say how to choose: ${first.keys}`);
      await p.locator("[data-testid='pty-auq-option']").nth(1).click();
      await showScreen(1);
      const after = await card();
      console.log(`    b30: ${JSON.stringify({ first: { ...first, preview: first.preview.slice(0, 40) }, after: { ...after, preview: after.preview.slice(0, 60) } })}`);
      if ((await p.locator("[data-testid='pty-auq-card']").count()) !== 1) throw new Error("b30: the click answered the question - the card is gone");
      if (after.focus !== 1) throw new Error(`b30: the card's focus is not on option 2 after the look: ${JSON.stringify(after)}`);
      if (/no preview/.test(after.preview) || !/▸ 4 insights|Subagents/.test(after.preview)) throw new Error(`b30: option 2's preview is not shown: ${after.preview}`);
    },
  });
}

// R55: a decision waiting in a pane that is NOT the active one - the signals that pull the eye to
// it are drawn together: the pane's ASKS YOU badge and the count in the window title (B155: the top
// bar's "Waiting for you" chip is gone with the top bar). Alpha gets the question (Claude Code's real 2.1.285
// screen), then beta is opened and becomes the active pane. Both themes.
for (const theme of ["dark", "light"]) {
  await step(`77-r55-asks-you-inactive-pane-${theme}`, {
    theme,
    width: 1440,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B30_SCREENS[0]]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await spawnAgent(p, "beta");
      await settle(p, 1200);
      const sig = await p.evaluate(() => ({
        // B217 / B911: the header's status for a decision is "Question Xm".
        badge: [...document.querySelectorAll("[data-testid='pane-signal'][data-kind='decision']")].map((b) => b.textContent?.replace(/\s+/g, " ").trim()),
        title: document.title,
      }));
      console.log(`    r55: ${JSON.stringify(sig)}`);
      // B88: the badge carries the wait's age after the word.
      if (!sig.badge.some((x) => /^Question/.test(x ?? ""))) throw new Error(`r55: no "Question" on the waiting pane: ${JSON.stringify(sig)}`);
      if (!/\d+/.test(sig.title)) throw new Error(`r55: the window title carries no count: ${sig.title}`);
      await noBareUnknown(p);
    },
  });
}

// R32: what a stranger meets on a first run or when something fails - each surface drawn once in
// its real surroundings, both themes. (The sign-in gate is states 61/62, a missing project folder
// is 68.)
for (const theme of ["dark", "light"]) {
  // Claude Code is not installed: the launcher says so before anything else.
  // B563 (the stranger test): the version read and the sign-in check fail the same way on such a
  // machine; only the not-found screen may speak - no banner quoting the error, no sign-in dialog.
  await step(`78-r32-claude-missing-${theme}`, {
    theme,
    extraInit:
      `window.__mockClaudeInstall = { found: false, path: null, version: null, error: "claude was not found on PATH" };` +
      `window.__mockLiveCatalog = { ccVersion: null, catalog: null, error: "claude binary not found in PATH" };` +
      `window.__mockAuth = { authenticated: false, error: "claude binary not found in PATH" };`,
    drive: async (p) => {
      await settle(p, 600);
      await mustSee(p, "[data-testid='claude-missing-gate']", "the Claude Code missing screen");
      for (const sel of ["[data-testid='cc-version-banner']", "[data-testid='auth-gate']"]) {
        if (await p.locator(sel).count()) throw new Error(`b563: ${sel} stacks over the not-found screen`);
      }
      // B599: Install opens the installer's terminal once; the screen then asks again by itself and
      // closes when Claude Code answers - no Re-check press.
      await p.locator("[data-testid='claude-install-start']").click();
      await mustSee(p, "[data-testid='claude-install-running']", "the installing line");
      if ((await p.evaluate(() => window.__installClaudeCalls)) !== 1) throw new Error("b599: Install did not call install_claude_code once");
      await p.evaluate((v) => {
        window.__mockClaudeInstall = { found: true, path: "/opt/claude", version: v, error: null };
        window.__mockLiveCatalog = { ccVersion: v, catalog: null, error: null };
      }, CC_MANIFEST_VERSION);
      await p.waitForSelector("[data-testid='claude-missing-gate']", { state: "detached", timeout: 8000 }).catch(() => {});
      if (await p.locator("[data-testid='claude-missing-gate']").count()) throw new Error("b599: the screen stays after Claude Code was found");
      // Sandbox run 2026-11-23: the version row then quoted the old "not found" error until the window
      // was focused again; the installed version is read again the moment Claude Code appears.
      await settle(p, 800);
      if (await p.locator("[data-testid='cc-version-banner']").count())
        throw new Error(`b599: a stale version row after the install: ${await p.locator("[data-testid='cc-version-banner']").innerText()}`);
    },
  });
  // B561: on Windows the screen leads with the PowerShell installer (npm's .cmd shim can stall).
  await step(`78-r32-claude-missing-win-${theme}`, {
    theme,
    platform: "win",
    extraInit: `window.__mockClaudeInstall = { found: false, path: null, version: null, error: "claude was not found on PATH" };`,
    drive: async (p) => {
      await settle(p, 600);
      const text = await p.locator("[data-testid='claude-missing-gate']").innerText();
      if (!text.includes("install.ps1") || !text.includes("PowerShell")) throw new Error(`b561: no PowerShell installer: ${text}`);
      // B599: the shot - Install pressed, the screen says where the installer runs.
      await p.locator("[data-testid='claude-install-start']").click();
      await mustSee(p, "[data-testid='claude-install-running']", "the installing line");
      const after = await p.locator("[data-testid='claude-missing-gate']").innerText();
      if (!after.includes("PowerShell window") || !after.includes("Open the installer again")) throw new Error(`b599: ${after}`);
      await settle(p, 200);
    },
  });
  // B207 (owner 2026-10-15): on Windows the caption buttons covered the banner's Dismiss; with the
  // sidebar hidden the window cluster sits on its left end. Nothing of the banner under either.
  for (const [platform, hidden] of [["win", false], ["win", true], ["mac", true]]) {
    await step(`79b-b207-cc-version-banner-${platform}-${hidden ? "sb-hidden" : "sb-pinned"}-${theme}`, {
      theme,
      platform,
      width: 1512,
      height: 900,
      extraInit: `window.__mockLiveCatalog = { ccVersion: "9.9.999", catalog: null, error: null };`,
      drive: async (p) => {
        await settle(p, 800);
        if (hidden) {
          await p.keyboard.press(platform === "mac" ? "Meta+b" : "Control+b");
          await settle(p, 400);
        }
        await mustSee(p, "[data-testid='cc-version-banner']", "the Claude Code version banner");
        await b207BannerClear(p);
      },
    });
  }
  // B690: Mizar started from cargo's deps folder (no session host beside it) says so in the same row,
  // stacked under the Claude Code version banner - both readable, nothing under the caption buttons.
  await step(`79d-b690-launch-warning-win-${theme}`, {
    theme,
    platform: "win",
    width: 1512,
    height: 900,
    extraInit:
      `window.__mockLiveCatalog = { ccVersion: "9.9.999", catalog: null, error: null };` +
      `window.__mockLaunchWarning = "Mizar was started from cargo's build folder (/mock/repo/src-tauri/target/release/deps), where the session host is not built beside it: sessions run without it and end when Mizar closes. Start /mock/repo/src-tauri/target/release/claude-launcher instead.";`,
    drive: async (p) => {
      await settle(p, 800);
      await mustSee(p, "[data-testid='launch-warning-banner']", "the deps-folder warning");
      await mustSee(p, "[data-testid='cc-version-banner']", "the Claude Code version banner beside it");
      await b207BannerClear(p);
    },
  });
  // B211 (owner pick A, 2026-10-18): with the banner up over open panes the caption buttons sit flat
  // on the banner's row, in its colour - no notch box hanging below it; the corner pane is ordinary.
  await step(`79c-b211-banner-over-panes-win-${theme}`, {
    theme,
    platform: "win",
    width: 2048,
    height: 1112,
    extraInit: `window.__mockLiveCatalog = { ccVersion: "9.9.999", catalog: null, error: null };`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await spawnAgent(p, "beta");
      await spawnAgent(p, "sandbox");
      await settle(p, 800);
      await mustSee(p, "[data-testid='cc-version-banner']", "the Claude Code version banner");
      await b207BannerClear(p);
      const g = await p.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom) }; };
        const banner = document.querySelector("[data-testid='cc-version-banner']");
        const cap = document.querySelector(".lc-caption-btns");
        const corner = document.querySelector(".lc-pane[data-corner~='tr']");
        return { banner: r(banner), cap: r(cap), corner: corner ? r(corner) : null,
          bannerBg: getComputedStyle(banner).backgroundColor, capBg: getComputedStyle(cap).backgroundColor };
      });
      console.log(`    b211: ${JSON.stringify(g)}`);
      if (g.cap.t !== 0 || g.cap.b > g.banner.b + 1) throw new Error(`b211: the caption buttons hang below the banner: ${JSON.stringify(g)}`);
      if (g.capBg !== g.bannerBg) throw new Error(`b211: the caption buttons are not on the banner's colour: ${JSON.stringify(g)}`);
      if (g.corner && g.corner.t < g.banner.b) throw new Error(`b211: the corner pane runs under the banner: ${JSON.stringify(g)}`);
    },
  });
  // The installed Claude Code is newer than the one the screen readers were tested on.
  await step(`79-r32-cc-version-banner-${theme}`, {
    theme,
    extraInit: `window.__mockLiveCatalog = { ccVersion: "9.9.999", catalog: null, error: null };`,
    drive: async (p) => {
      await settle(p, 800);
      await mustSee(p, "[data-testid='cc-version-banner']", "the Claude Code version banner");
      await b207BannerClear(p);
    },
  });
  // The session ended (Claude Code exited): the pane says so and offers a way back.
  await step(`80-r32-pane-ended-${theme}`, {
    theme,
    width: 1100,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate((s2) => window.__mockEmit("claude-stream:" + s2, { type: "end" }), sid);
      await settle(p, 900);
      const txt = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (!/ended|exited|restart|resume/i.test(txt)) throw new Error("r32: an ended session does not say so in its pane");
    },
  });
  // Claude Code sits at a usage limit: a calm status row, not a question card.
  await step(`81-r32-usage-limit-${theme}`, {
    theme,
    width: 1100,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      // Claude Code's own banner template (cc-usage-limit.test.ts AUTO_AT) under its prompt row.
      const screen = ["> ", "  ctx: ? | 5h: 100% →0:52 | 7d: 48%/57% | msg ? | opus-5 @high", "  Usage limit reached · continuing automatically at 8:49pm · esc to cancel"].join("\r\n");
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, screen]);
        await settle(p, 500);
      }
      await p.waitForSelector("[data-testid='usage-limit-notice']", { timeout: 6000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-limit-notice']", "the usage limit notice");
    },
  });
}

// R56: the Settings pages no other state opens (Attention is 05, Interface 05b; 66 checks Messages is gone), each
// with its page drawn and a control on it; one theme each, alternating. (B264: the "Approve tools
// here" page is gone.)
for (const [page, theme] of [["Appearance", "dark"], ["New sessions", "light"], ["Updates", "dark"]]) {
  await step(`82-r56-settings-${page.toLowerCase().replace(/\s+/g, "-")}-${theme}`, {
    theme,
    drive: async (p) => {
      await p.keyboard.press("Control+Comma");
      await settle(p, 400);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: page }).first().click();
      await settle(p, 400);
      const controls = await p.evaluate(() => {
        const main = document.querySelector("[data-testid='settings-screen']");
        const nav = main?.querySelector("nav");
        return [...(main?.querySelectorAll("button, input, select, [role='radio'], [role='switch']") ?? [])].filter((c) => !nav?.contains(c) && c.getClientRects().length > 0).length;
      });
      if (controls === 0) throw new Error(`r56: the ${page} page shows no control`);
    },
  });
}
