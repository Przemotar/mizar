// Gate states: transcript states of batches 1-2 (s837), the subagent tray and the perf HUD.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo, BATCH12, SUBAGENTS } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, foldPictureGroups, dockFits } from "../helpers.mjs";

/** The mirror of `mustSee`: a state that must NOT contain a piece of text. */
const mustNotSee = async (p, text, what) => {
  const n = await p.getByText(text, { exact: true }).count();
  if (n > 0) throw new Error(`${what} is still on screen (${n} × "${text}")`);
};

/** New style: open the action row whose title contains `text` (a click toggles it). */
const openNewRow = async (p, text) => {
  const row = p.locator("[data-testid='nc-action-row'] > button", { hasText: text }).first();
  if ((await row.count()) === 0) throw new Error(`no action row "${text}"`);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click({ force: true });
  await settle(p, 500);
};

for (const theme of ["dark", "light"]) {
  const n = theme === "dark" ? "22" : "23";
  await step(`${n}-batch12-actions-${theme}`, {
    ...(theme === "light" ? { theme } : {}),
    drive: async (p) => {
      await spawnAndStream(BATCH12, sid)(p);
      // T1761 (windowed rendering) — TWO honest consequences this fixture had to absorb.
      //
      // 1. A step body that is off screen is not mounted, so the assertions below scroll to the top
      //    first: "it renders when you look at it" is the contract a windowed list can keep.
      // 2. A CLOSED step no longer keeps its widget in the DOM behind a CSS collapse. Before T1761
      //    the `dispatch-fold` assertion passed on an element that was in the document and not on
      //    screen - a card the operator could not see. The card's own contract (T1759: "a step opens
      //    its body on click") is what the fixture drives now: the SendMessage step is CLICKED, and
      //    the fold is asserted after that.
      await p.evaluate(() => {
        const v = document.querySelector("[data-testid='transcript']");
        if (!v) return;
        v.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true })); // the reader's hand (B834)
        v.scrollTop = 0;
      });
      await settle(p, 700);
      await p.evaluate(() => {
        const v = document.querySelector("[data-testid='transcript']");
        const step = [...(v?.querySelectorAll("[data-testid='work-card-steps'] button") ?? [])].find(
          (b) => (b.textContent || "").includes("SendMessage"),
        );
        if (step) {
          step.scrollIntoView({ block: "center" });
          step.click();
        }
      });
      await settle(p, 900);
      await mustSee(p, "[data-testid='auq-answer']", "the answered question card (point 1)");
      // Point 1's actual contract, and the reason these fixtures exist: NO generic "Used" row.
      await mustNotSee(p, "Used", "the generic row points 1 and 15 removed");
      // Owner 2026-09-29: New is the one style. Point 15 there: the SendMessage row opens the
      // message to the worker; point 3: the edit row opens its diff.
      await openNewRow(p, "SendMessage");
      await mustSeeText(p, "Amendment to point 3", "the message to the worker, opened from its row (point 15)");
      await openNewRow(p, "Edited");
      await mustSee(p, "[data-testid='nc-diff']", "the diff an edit row opens (point 3)");
    },
  });
}

for (const theme of ["dark", "light"]) {
  const n = theme === "dark" ? "26" : "27";
  await step(`${n}-subagent-tray-${theme}`, {
    ...(theme === "light" ? { theme } : {}),
    extraInit: SUBAGENTS,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      // B911: a helper's row is its name, what it does and its time; its kind, model and effort are the
      // row's tooltip (they were columns, and R53 kept the kind whole).
      const g = await dockFits(p, "s837 8");
      if (g.sum !== "2 helpers work" || g.rows.length !== 2) throw new Error(`s837 8: the panel says "${g.sum}" over ${g.rows.length} rows`);
      if (g.rows.some((r) => r.is !== "dock-helper" || !r.running || r.doing !== "Bash pnpm vitest run" || !/^\d+:\d\d$/.test(r.time))) throw new Error(`s837 8: a helper's row: ${JSON.stringify(g.rows)}`);
      const hint = await p.locator("[data-testid='dock-helper'] .row").first().getAttribute("title");
      if (!/^general-purpose · Opus 5\S* · med · 248.8k tokens$/m.test(hint ?? "")) throw new Error(`r53: the tooltip does not say its kind, model, effort and tokens: ${hint}`);
    },
  });
}

// s842 obs 14: the perf HUD is a DEBUG surface, so nothing else in this gate ever opens it — which
// is exactly how a debug overlay ships broken. The state is driven the way the operator reaches it
// (the stored flag the Settings toggle writes), over a populated pane, with `perf_sample` mocked
// so the process rows have content instead of the empty state.
const PERF_SAMPLE = `window.__mockPerfSample = {
  supported: true, note: null, sampled_at_ms: Date.now(), sample_cost_ms: 1.4, launcher_pid: 4242,
  processes: [
    { pid: 4242, ppid: 1, role: "launcher", label: "claude-launcher", rss_kb: 184320, cpu_ms: 9100, elapsed_s: 640 },
    { pid: 4243, ppid: 4242, role: "webkit", label: "WebContent", rss_kb: 421888, cpu_ms: 31200, elapsed_s: 640 },
    { pid: 4321, ppid: 4242, role: "claude", label: "claude", rss_kb: 96256, cpu_ms: 5400, elapsed_s: 300, session_id: "mock-sess-1" },
  ],
};`;

for (const theme of ["dark", "light"]) {
  const n = theme === "dark" ? "28" : "29";
  await step(`${n}-perf-hud-${theme}`, {
    ...(theme === "light" ? { theme } : {}),
    extraInit: `window.localStorage.setItem("claude-launcher:perf-hud", "1");\n${PERF_SAMPLE}`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await mustSee(p, "[data-testid='perf-hud']", "the perf HUD overlay (s842, obs 14)");
      await mustSee(p, "[data-testid='perf-hud-close']", "its close control");
    },
  });
}

// B80 (owner request 2026-10-06): the same HUD on Windows - WebView2 rows by ancestry, several
// claude sessions, and no macOS-only note or WebKit footnote. Narrow light and wide dark.
const PERF_SAMPLE_WIN = `window.__mockPerfSample = {
  supported: true, note: null, sampled_at_ms: Date.now(), sample_cost_ms: 0.6, launcher_pid: 4242,
  processes: [
    { pid: 4242, ppid: 900, role: "launcher", label: "launcher", rss_kb: 151552, cpu_ms: 9100, elapsed_s: 640 },
    { pid: 5001, ppid: 4242, role: "webview", label: "WebView2", rss_kb: 98304, cpu_ms: 2100, elapsed_s: 640 },
    { pid: 5002, ppid: 5001, role: "webview", label: "WebView2 renderer", rss_kb: 389120, cpu_ms: 30100, elapsed_s: 640 },
    { pid: 5003, ppid: 5001, role: "webview", label: "WebView2 gpu-process", rss_kb: 120832, cpu_ms: 8800, elapsed_s: 640 },
    { pid: 7001, ppid: 7000, role: "claude", label: "claude 17d2fd41", rss_kb: 276048, cpu_ms: 15400, elapsed_s: 3000, session_id: "17d2fd41-0f0e-4a52-9a52-1179b51d9d49" },
    { pid: 7002, ppid: 7010, role: "claude", label: "claude 0a1b2c3d", rss_kb: 86376, cpu_ms: 2200, elapsed_s: 300, session_id: "0a1b2c3d-4e5f-4a52-9a52-293a97e69752" },
  ],
};`;

for (const [theme, width] of [["dark", 1440], ["light", 700]]) {
  await step(`130-b80-perf-hud-windows-${theme}`, {
    theme,
    width,
    extraInit: `window.localStorage.setItem("claude-launcher:perf-hud", "1");\n${PERF_SAMPLE_WIN}`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await mustSee(p, "[data-testid='perf-hud']", "the perf HUD overlay");
      await settle(p, 1500);
      if ((await p.locator("[data-testid='perf-hud-proc']").count()) !== 6) throw new Error("b80: expected 6 process rows");
      if ((await p.getByText("macOS only", { exact: false }).count()) > 0) throw new Error("b80: the macOS-only note is up");
      if ((await p.getByText("WebKit helpers", { exact: false }).count()) > 0) throw new Error("b80: the WebKit footnote is up");
    },
  });
}

// B181: Claude Code 2.1.299 compacts a 200K+ conversation left idle ~54 min (`trigger: "idle"`).
// The card says "while idle" and how to get the full conversation back, under the last reply in a
// narrow pane; both themes.
const IDLE_COMPACT = [
  ...convo,
  { type: "system", subtype: "compact_boundary", content: "Conversation compacted", session_id: sid, compactMetadata: { trigger: "idle", preTokens: 212400, postTokens: 18900 } },
  { type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context. Summary: the repo state was checked, two files are modified." } },
];
for (const theme of ["dark", "light"]) {
  await step(`181-b181-compact-idle-${theme}`, {
    theme,
    width: 760,
    drive: async (p) => {
      await spawnAndStream(IDLE_COMPACT, sid)(p);
      await mustSee(p, "[data-testid='compact-idle-note']", "the idle-compaction note");
      const t = await p.evaluate(() => document.querySelector("[data-testid='compact-card']")?.textContent ?? "");
      if (!/· while idle/.test(t) || !/\/rewind/.test(t)) throw new Error(`b181: the card says ${JSON.stringify(t.slice(0, 200))}`);
    },
  });
}

// B184 (owner 2026-10-14, two shots of the Claude app): a picture the agent sends shows in the
// reply - the caption as text, the picture large under it - and the group that read a picture shows
// it small on its header. A neutral render from the repo stands in for the picture (mock names).
const B184_PNG = (await import("node:fs")).readFileSync(new URL("../../../screenshots/state-2-dark.png", import.meta.url)).toString("base64");
const B184_CONVO = [
  convo[0],
  { type: "assistant", message: { id: "msg_b184a", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Rendering the four keys before and after the trim." }, { type: "tool_use", id: "tu_b184r", name: "Read", input: { file_path: "/tmp/scratch/keys-before-after.png" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b184r", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: B184_PNG } }] }] } },
  { type: "assistant", message: { id: "msg_b184b", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b184s", name: "SendUserFile", input: { files: ["/tmp/scratch/keys-before-after.png"], caption: "Your four keys: the row above is before the trim, the row below after it.", status: "normal", display: "render" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b184s", content: "1 file delivered to user.\n  /tmp/scratch/keys-before-after.png → file_uuid: mock" }] } },
  { type: "assistant", message: { id: "msg_b184c", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "The margin sits in the icons themselves; the full-key mode now trims it." }], usage: { input_tokens: 4200, output_tokens: 120 } } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9000, session_id: sid, usage: { input_tokens: 4200, output_tokens: 120 } },
];
// B365 (reports 2026-10-23-1730): mid-turn, the file being sent streams as Claude Code's screen text
// (the caption, then `› [image] <path> (<size>)` rows). The fragment draws the card the landed row
// draws - the caption, then the picture - instead of the [image] rows. Dark wide, light narrow.
for (const [theme, width] of [["dark", 1512], ["light", 760]]) {
  await step(`365-b365-streaming-sent-image-${theme}`, {
    theme,
    width,
    extraInit: `window.__mockFileBase64 = { mime: "image/png", data: ${JSON.stringify(B184_PNG)} };`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "show me the mockups" } })), sid);
      const screen = "Screen mockups: B Review (light and dark, my pick), A Trace, C Case file.\n› [image] ~/work/shots/sketch-b-light.png (234KB)";
      await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-probe-live-reply", { detail: { sessionId: s2, text } })), [sid, screen]);
      await settle(p, 900);
      await mustSee(p, "[data-testid='live-reply-fragment'] [data-testid='sent-file-card'] [data-testid='image-card']", "the streaming picture, large");
      const g = await p.evaluate(() => {
        const frag = document.querySelector("[data-testid='live-reply-fragment']");
        const img = frag?.querySelector("[data-testid='image-card']")?.getBoundingClientRect();
        return { rows: /\[image\]/.test(frag?.textContent ?? ""), caption: (frag?.textContent ?? "").includes("Screen mockups"), h: img ? Math.round(img.height) : 0 };
      });
      console.log(`    b365 ${theme}: ${JSON.stringify(g)}`);
      if (g.rows) throw new Error("b365: the screen's [image] rows are still drawn as text");
      if (!g.caption) throw new Error("b365: the caption is missing");
      if (g.h < 120 || g.h > 420) throw new Error(`b365: the picture's size: ${JSON.stringify(g)}`);
    },
  });
}

for (const [theme, width] of [["dark", 1512], ["light", 1512], ["dark", 760]]) {
  await step(`184-b184-sent-image-${width}-${theme}`, {
    theme,
    width,
    extraInit: `window.__mockFileBase64 = { mime: "image/png", data: ${JSON.stringify(B184_PNG)} };`,
    drive: async (p) => {
      await spawnAndStream(B184_CONVO, sid)(p);
      await mustSee(p, "[data-testid='sent-file-card'] [data-testid='image-card']", "the sent picture, large");
      await foldPictureGroups(p);
      await mustSee(p, "[data-testid='nc-group-thumb']", "the group's thumbnail");
      const g = await p.evaluate(() => {
        const img = document.querySelector("[data-testid='image-card']");
        const b = img?.getBoundingClientRect();
        return { w: b ? Math.round(b.width) : 0, h: b ? Math.round(b.height) : 0, col: Math.round(document.querySelector(".lc-pane")?.getBoundingClientRect().width ?? 0), generic: /SendUserFile/.test(document.querySelector(".lc-pane")?.textContent ?? "") };
      });
      console.log(`    b184 ${width} ${theme}: ${JSON.stringify(g)}`);
      if (g.generic) throw new Error("b184: SendUserFile still drawn as a tool row");
      if (g.h < 120 || g.h > 420 || g.w > g.col) throw new Error(`b184: the picture's size: ${JSON.stringify(g)}`);
    },
  });
}
