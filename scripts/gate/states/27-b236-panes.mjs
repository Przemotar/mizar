// Gate states: B236 batch 2 - panes and the conversation (docs/redesign/b236/BUILD.md, findings F6,
// F7, F8, F14, F15, F16, F21, F23; F40 is a check in 125-b70-permission-stack-count-*, F8's clone
// Retry one in 182-b179-failed-dark). Each check fails on the render before its fix.
// Ground rule (CRITIC.md): amber appears in the main window only as a waiting pane's warm glow.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo, B30_SCREENS, B14_BG_START, sandboxSubagent } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { emit, mustSee, B61_REPO } from "../helpers.mjs";

const fail = (f, what, data) => {
  throw new Error(`b236-${f}: ${what}: ${JSON.stringify(data)}`);
};

/** In-page: the computed colour a token resolves to inside `host` (default: the root). */
const PROBE = `window.__b236Probe = (token, host) => {
  const s = document.createElement("span");
  s.style.color = "var(" + token + ")";
  (host || document.body).appendChild(s);
  const c = getComputedStyle(s).color;
  s.remove();
  return c;
};`;

// ---------------------------------------------------------------- F6: the pane's ⋯ focus ring
for (const theme of ["dark", "light"]) {
  await step(`236-f6-pane-menu-ring-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: PROBE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 500);
      // open the menu, close it with Esc: focus returns to the button, drawn as keyboard focus
      await p.locator(".lc-grid > .lc-pane:not([data-minimized]) button[aria-label='More actions']").first().click();
      await settle(p, 300);
      await p.keyboard.press("Escape");
      await settle(p, 400);
      const g = await p.evaluate(() => {
        const b = document.activeElement;
        const head = b?.closest(".lc-pane-header") ?? document.body;
        const cs = b ? getComputedStyle(b) : null;
        return {
          label: b?.getAttribute("aria-label") ?? null,
          outline: cs ? `${cs.outlineStyle} ${cs.outlineColor}` : null,
          color: cs?.outlineColor ?? null,
          accent: window.__b236Probe("--accent", head),
          ring: window.__b236Probe("--ring", head),
        };
      });
      console.log(`    b236-f6 ${theme}: ${JSON.stringify(g)}`);
      if (g.label !== "More actions" || !/solid/.test(g.outline ?? "")) fail("f6", "the ⋯ button is not the focused, ringed control", g);
      if (g.color === g.accent || g.color !== g.ring) fail("f6", "the ⋯ focus ring is not the neutral ring colour", g);
    },
  });
}

// ---------------------------------------------------------------- F7: the repo view open
// The branch field reads "main · 2 mod" in the bar's own colour, with no amber underline.
for (const theme of ["dark", "light"]) {
  await step(`236-f7-repo-open-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: B61_REPO(null) + PROBE,
    drive: async (p) => {
      // one pane, so the bar is wide enough to spell "main · 2 mod" (under 640 px it folds to a dot)
      await spawnAndStream(convo.slice(0, 8), sid)(p);
      await settle(p, 600);
      await p.waitForSelector("[data-testid='statusline-branch']", { timeout: 8000 }).catch(() => {});
      await p.locator("[data-testid='statusline-branch']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='repo-widget']", "the repo view");
      const g = await p.evaluate(() => {
        const b = document.querySelector("[data-testid='statusline-branch']");
        const st = b?.querySelector(".git-status");
        const bs = b ? getComputedStyle(b) : null;
        return {
          pressed: b?.getAttribute("aria-pressed"),
          text: b?.textContent ?? null,
          branchColor: bs?.color ?? null,
          shadow: bs?.boxShadow ?? null,
          statusColor: st ? getComputedStyle(st).color : null,
          statusBg: st ? getComputedStyle(st).backgroundColor : null,
          sep: st?.textContent ?? null,
          sepGap: st ? Math.round(st.getBoundingClientRect().left - b.querySelector(".branch-name").getBoundingClientRect().right) : null,
          warn: window.__b236Probe("--fg-warn", b ?? document.body),
          accent: window.__b236Probe("--accent", b ?? document.body),
        };
      });
      console.log(`    b236-f7 ${theme}: ${JSON.stringify(g)}`);
      // F7
      if (g.pressed !== "true" || !/main/.test(g.text ?? "") || !/2 mod/.test(g.text ?? "")) fail("f7", "the branch field", g);
      if (g.statusColor !== g.branchColor || g.statusColor === g.warn) fail("f7", "'2 mod' is not in the bar's own colour", g);
      if (g.statusBg !== "rgba(0, 0, 0, 0)") fail("f7", "'2 mod' sits on a tinted chip", g);
      if (g.shadow !== "none") fail("f7", "the open branch field draws a line under its text", g);
      if (!/^· \d/.test(g.sep ?? "") || !(g.sepGap >= 3)) fail("f7", "no ' · ' between the branch and its count", g);
    },
  });
}

// ---------------------------------------------------------------- F23: a side panel narrows the column
// The 177-b155-5-artifacts drive: alpha's Artifacts panel open beside its conversation (three panes at
// his Mac width). The composer keeps its "+", and the banner's model line stays one line.
const ART = (() => {
  const t = (min) => new Date(Date.now() - min * 60000).toISOString();
  const records = [
    { kind: "use", tool_use_id: "a4", timestamp: t(20), input: { file_path: "/mock/alpha/now-a-a2.html" } },
    { kind: "result", tool_use_id: "a4", timestamp: t(20), is_error: false, result: { url: "https://claude.ai/artifact/mockNowA2", path: "/mock/alpha/now-a-a2.html", title: "Now, A and A2" } },
  ];
  const page = `<!doctype html><html><body style="margin:0;font:14px system-ui;background:hsl(210 20% 12%);color:#eee"><div style="padding:24px"><h1 style="font-size:20px">Now, A and A2</h1></div></body></html>`;
  return `window.__mockArtifacts = ${JSON.stringify({ records, plan: null, plan_at: null })};
window.__mockArtifactPages = ${JSON.stringify({ "/mock/alpha/now-a-a2.html": page })};
window.__mockAccount = { display_name: "Alpha Owner", email: null, plan: "Max 20×", initials: "AO", plan_name: "Ultra" };
window.__mockCcVersion = "2.1.328";
(() => { const orig = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (cmd, args) => cmd === "session_artifacts" && args?.uuid !== "mock-sess-1" ? Promise.resolve({ records: [], plan: null, plan_at: null }) : orig(cmd, args); })();`;
})();

for (const theme of ["dark", "light"]) {
  await step(`236-f23-side-panel-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: ART,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await spawnAgent(p, "sandbox");
      await settle(p, 600);
      await p.locator(".lc-grid > .lc-pane:not([data-minimized]) button[aria-label='More actions']").first().click();
      await settle(p, 300);
      await p.locator("[data-testid='menu-artifacts']").click();
      await p.keyboard.press("Escape");
      await settle(p, 700);
      await mustSee(p, "[data-testid='artifacts-panel']", "the side panel");
      const g = await p.evaluate(() => {
        const pane = document.querySelector("[data-testid='artifacts-panel']")?.closest(".lc-pane");
        const plus = pane?.querySelector("[data-testid='composer-plus']");
        const line = pane?.querySelector("[data-testid='banner-model-line']");
        const col = pane?.querySelector(".lc-pane-input")?.getBoundingClientRect();
        return {
          colW: col ? Math.round(col.width) : null,
          plus: plus && plus.getClientRects().length ? Math.round(plus.getBoundingClientRect().width) : 0,
          line: line?.textContent ?? null,
          // B553: the banner's version is the session process's, and the plan rides the model line
          version: pane?.textContent?.match(/Claude Code\s*v([\d.]+)/)?.[1] ?? null,
          lineH: line ? Math.round(line.getBoundingClientRect().height) : null,
          lineWraps: line ? line.scrollHeight > line.clientHeight + 1 : null,
        };
      });
      console.log(`    b236-f23 ${theme}: ${JSON.stringify(g)}`);
      if (!(g.colW < 340)) fail("f23", "the side panel did not narrow the column (the state proves nothing)", g);
      if (!(g.plus > 0)) fail("f23", "the composer lost its '+' in the narrow column", g);
      if (g.lineWraps !== false || !(g.lineH <= 20)) fail("f23", "the banner's model line wraps", g);
      if (!/· Claude Ultra$/.test(g.line ?? "")) fail("b553", "the banner's model line does not end with the plan", g);
      if (g.version !== "2.1.328") fail("b553", "the banner does not name the session process's version", g);
    },
  });
}

// ---------------------------------------------------------------- F8 (first run): neutral
for (const [theme, width] of [["dark", 2048], ["light", 900]]) {
  await step(`236-f8-first-run-${theme}-${width}`, {
    theme,
    width,
    height: width > 1500 ? 1112 : 900,
    extraInit: `window.__mockAgents = [];` + PROBE,
    drive: async (p) => {
      await settle(p, 600);
      await mustSee(p, "[data-testid='empty-add-project']", "the way to add a first project");
      const g = await p.evaluate(() => {
        const b = document.querySelector("[data-testid='empty-add-project']");
        const n = document.querySelector(".lc-first-steps .n");
        return {
          btnBg: b ? getComputedStyle(b).backgroundColor : null,
          discBorder: n ? getComputedStyle(n).borderTopColor : null,
          discBg: n ? getComputedStyle(n).backgroundColor : null,
          primary: window.__b236Probe("--fg-primary"),
          strong: window.__b236Probe("--border-strong"),
          elevated: window.__b236Probe("--bg-elevated"),
        };
      });
      console.log(`    b236-f8 first run ${theme}: ${JSON.stringify(g)}`);
      if (g.btnBg !== g.primary) fail("f8", "'Add project…' is not the neutral primary", g);
      if (g.discBorder !== g.strong || g.discBg !== g.elevated) fail("f8", "the step discs are tinted", g);
    },
  });
}

// ---------------------------------------------------------------- F14 (one inset)
// Alpha's question card in its pane, next to a second pane. (B264: alpha's hook permission card,
// F8's "Allow once", went with the hook; the -p question card this drove went with the -p transport,
// so the check reads Claude Code's own question, the PTY card: a multi-select one, whose rows carry
// the mark the check measures.)
const F14_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-ms-next-typed-2.1.289.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n");
for (const theme of ["dark", "light"]) {
  await step(`236-f8-f14-prompts-${theme}`, {
    theme,
    extraInit: PROBE,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + F14_SCREEN.join("\r\n")]);
        await settle(p, 700);
      }
      await spawnAgent(p, "repo");
      await settle(p, 800);
      await mustSee(p, "[data-testid='pty-auq-card'] .lc-ask-head", "the in-pane question card");
      const g = await p.evaluate(() => {
        const card = document.querySelector("[data-testid='pty-auq-card']");
        const left = (el) => (el ? Math.round(el.getBoundingClientRect().left) : null);
        return {
          edges: {
            head: left(card?.querySelector(".lc-ask-head > svg")),
            question: left(card?.querySelector(".lc-ask-title")),
            answers: left(card?.querySelector("[data-testid='pty-auq-scroll']")),
          },
          // B911: the answers are rows with a ground of their own; their numbers stand in one column
          keys: [...new Set([...card.querySelectorAll("[data-testid='pty-auq-option'] .lc-ask-key")].map(left))],
        };
      });
      console.log(`    b236-f8-f14 ${theme}: ${JSON.stringify(g)}`);
      const xs = Object.values(g.edges);
      if (xs.some((x) => x === null) || Math.max(...xs) - Math.min(...xs) > 2 || g.keys.length !== 1) fail("f14", "the question card's left edges differ", g);
    },
  });
}

// ---------------------------------------------------------------- F15 + F16 + F21: the four states
// The 177-b155-3-attention drive: alpha with a question up, beta's unseen turn, sandbox waiting on its
// background command ("background 0:01 · you can write", B245), repo whose spawn failed.
const attention = async (p) => {
  await spawnAndStream([
    { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
  ], sid)(p);
  for (let k = 0; k < 2; k++) {
    await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B30_SCREENS[0]]);
    await settle(p, 450);
  }
  await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
  await spawnAgent(p, "beta");
  // B372: a command alone no longer reads "background"; sandbox runs a subagent too
  await sandboxSubagent(p);
  await spawnAgent(p, "sandbox");
  await emit(p, "mock-sess-2", convo, 60);
  await emit(p, "mock-sess-3", [...convo.slice(0, 4), ...B14_BG_START, convo[convo.length - 1]], 60);
  await p.evaluate(() => { window.__mockSpawnError = "spawn failed: claude exited with code 1"; });
  await spawnAgent(p, "repo");
  await p.evaluate(() => { window.__mockSpawnError = undefined; });
  await settle(p, 2000);
};

const headers = (p) => p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => {
  const t = el.querySelector(".lc-pane-header .session-title");
  const sig = el.querySelector("[data-testid='pane-signal']");
  // B911: the caret (the project's past sessions) keeps its place after the title; it is drawn with the pane's
  // buttons, on hover, and leaves a header under 560 px
  const chev = el.querySelector(".lc-pane-header [data-testid='pane-past-sessions']");
  const vis = (x) => Boolean(x && x.getClientRects().length && x.getBoundingClientRect().width > 0);
  return {
    agent: el.querySelector("[data-testid='pane-agent-badge']")?.textContent ?? null,
    attn: el.getAttribute("data-attn"),
    title: t?.textContent ?? null,
    titleCut: t ? t.scrollWidth > t.clientWidth + 1 : null,
    titleShown: vis(t),
    sig: sig?.textContent ?? null,
    sigCut: sig ? sig.scrollWidth > sig.clientWidth + 1 : null,
    chevron: vis(chev),
    failedCard: Boolean(el.querySelector("[data-testid='refusal-banner']")),
    input: Boolean(el.querySelector(".lc-pane-input")),
    restart: Boolean(el.querySelector("[data-testid='error-restart']")),
    head: Math.round(el.querySelector(".lc-pane-header")?.getBoundingClientRect().width ?? 0),
    // B638: the close x is inside the header row and drawn (not pushed past its right edge)
    closeIn: (() => {
      const x = el.querySelector(".lc-pane-header [aria-label='Close session']");
      const row = el.querySelector(".lc-pane-header-row1");
      if (!x || !row) return false;
      const b = x.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return b.width > 0 && b.left >= r.left - 0.5 && b.right <= r.right + 0.5;
    })(),
    over: (() => { const row = el.querySelector(".lc-pane-header-row1"); return row ? row.scrollWidth - row.clientWidth : null; })(),
    // B662: every button of the row (minimize, pop out, full window, the menu, close) whole inside it
    ctrlsCut: (() => {
      const row = el.querySelector(".lc-pane-header-row1");
      if (!row) return ["no row"];
      const r = row.getBoundingClientRect();
      return [...row.querySelectorAll("button.ctrl, [data-testid='pane-overflow-trigger']")]
        .filter((b) => getComputedStyle(b).display !== "none")
        .filter((b) => { const x = b.getBoundingClientRect(); return !(x.width >= 14 && x.left >= r.left - 0.5 && x.right <= r.right + 0.5); })
        .map((b) => b.getAttribute("aria-label") ?? b.getAttribute("data-testid") ?? "?");
    })(),
  };
}));

// B638 (report 2026-11-24-1840): his pane was ~588 px wide (1442 px here) and named a 15-letter
// project ("claude-launcher" there, a mock name of the same length here) beside the long status
const LONG_NAME = `window.__mockAgents = [
  { id: "alpha", label: "alpha", working_dir: "projects/alpha", default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
  { id: "repo", label: "repo", working_dir: "projects/workspace", default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
  { id: "beta", label: "beta", working_dir: "projects/beta", default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
  { id: "sandbox", label: "sandbox-launcher", working_dir: "C:/mock/sandbox", user_added: true, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
];`;
// B662 (report 2026-11-27-0955, panes 440-588 px): the buttons were cut while the status kept its
// width; his rule: the buttons always show whole, the status text truncates first. The window at 900 px gives
// the 2x2 grid ~440 px panes.
const NAMES = { 1512: "236-f15-f16-attention", 1442: "236-f15-b638-close-588", 900: "236-b662-buttons-440" };
for (const [theme, width] of [["dark", 1512], ["light", 1512], ["dark", 1442], ["dark", 900], ["light", 900]]) {
  await step(`${NAMES[width]}-${theme}`, {
    theme,
    width,
    extraInit: width === 1512 ? "" : LONG_NAME,
    height: 900,
    drive: async (p) => {
      await attention(p);
      const list = await headers(p);
      console.log(`    b236-f15-f16 ${theme} ${width}: heads ${list.map((x) => x.agent + ":" + x.head).join(" ")}`);
      const sa = list.find((x) => x.attn === "background");
      const re = list.find((x) => x.agent === "RE");
      if (!sa || !/^Subagent .*you can write/.test(sa.sig ?? "")) fail("f15", "the sandbox pane is not the long-status one (the state proves nothing)", sa);
      // audit pick 1 (2026-11-20, replaces F15's order): the status stays whole; the name gives way first
      if (sa.sigCut && sa.titleShown) fail("pick1", "the status word is cut while the session name still shows", sa);
      // F21: the caret after every shown name
      for (const x of list) if (x.titleShown && x.chevron !== x.head > 560) fail("f21", "a pane's breadcrumb lost its caret", x);
      // F16: the failed pane offers Restart / Close only
      if (!re || !re.failedCard || !re.restart) fail("f16", "the repo pane is not the failed one (the state proves nothing)", re);
      if (re.input) fail("f16", "the failed pane still offers an input box", re);
      // B638: every pane keeps its close x, the long-status one too
      for (const x of list) if (!x.closeIn) fail("b638", "a pane's close x is outside its header", x);
      // B662: no pane's buttons are cut, at any width; the status gives way instead
      for (const x of list) if (x.ctrlsCut.length) fail("b662", `a pane's buttons are cut: ${x.ctrlsCut.join(", ")}`, x);
      if (width === 900 && !(sa.head < 460)) fail("b662", "the long-status pane is not ~440 px (the state proves nothing)", sa);
    },
  });
}

// F21 at the 10-multipane drive: alpha working in a half-width pane (under 600 px of header)
await step("236-f21-multipane-dark", {
  drive: async (p) => {
    await spawnAgent(p, "alpha");
    await spawnAgent(p, "repo");
    await spawnAgent(p, "beta");
    await settle(p, 600);
    for (const ev of convo) {
      await p.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), ["mock-sess-1", JSON.stringify(ev)]);
    }
    await settle(p, 800);
    const list = await headers(p);
    console.log(`    b236-f21: ${JSON.stringify(list)}`);
    const al = list.find((x) => x.agent === "AL");
    if (!al || !al.sig || !(al.head < 600)) fail("f21", "alpha is not the narrow pane with a status word (the state proves nothing)", al);
    for (const x of list) if (x.titleShown && x.chevron !== x.head > 560) fail("f21", "a pane's breadcrumb lost its caret", x);
    // B575: a press inside a pane that is not active (alpha; beta, opened last, is) moves the ring there
    const pressed = await p.evaluate(() => {
      const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
      const target = panes.find((el) => !el.classList.contains("active") && el.querySelector(".lc-pane-header, header"));
      if (!target) return -1;
      (target.querySelector(".lc-pane-body, main, [data-pane-tab]") ?? target).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      return panes.indexOf(target);
    });
    await settle(p, 300);
    // B554 (owner pick E): the pane you are in wears a ring (B911: the 2 px outline alone, its border says
    // the project or the wait); a finished pane beside it does not borrow it
    const ring = await p.evaluate(() => {
      const ink = getComputedStyle(document.documentElement).getPropertyValue("--pane-focus-ring").trim();
      const probe = document.createElement("i");
      probe.style.color = ink;
      document.body.appendChild(probe);
      const inkRgb = getComputedStyle(probe).color;
      probe.remove();
      return [...document.querySelectorAll(".lc-grid > .lc-pane")].map((el) => {
        const s = getComputedStyle(el);
        return { active: el.classList.contains("active"), ready: el.classList.contains("ready-state"), outline: s.outlineStyle === "none" ? "none" : s.outlineWidth, outlineInk: s.outlineColor === inkRgb, borderInk: s.borderTopColor === inkRgb };
      });
    });
    console.log(`    b554 f21: ${JSON.stringify(ring)}`);
    const act = ring.filter((r) => r.active);
    if (act.length !== 1 || act[0].outline !== "2px" || !act[0].outlineInk) fail("b554", "the active pane does not wear the ring", ring);
    if (ring.some((r) => !r.active && (r.borderInk || r.outline !== "none"))) fail("b554", "a pane that is not active wears the ring", ring);
    if (pressed < 0 || !ring[pressed]?.active) fail("b575", "a press inside a pane did not make it the active one", { pressed, ring });
  },
});
