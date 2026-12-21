// Gate states: B691 (his request 28.11, D0042 / D0043) - the profiler's own window
// (`index.html?profiler=1`). B691.1 is the shell: the header (the view's name, the flag count only
// when something is marked, "Report something odd…"), the Overview / Timeline / Processes tabs, and
// each view's "Collecting…" until its data comes. B691.5: the Overview's tiles and flags from a
// fixture (mock names, 28.11's magnitudes): nothing marked, four flags, one folded flag. B691.6: the
// Timeline's tracks and a clicked moment's IPC table. Both
// themes, both platforms, at a profiler window's size (1400 x 900).
import { URL_ } from "../server.mjs";
import { step, settle } from "../harness.mjs";

/** The fixture, run in the page: a snapshot as a function of now, and 30 s of the live IPC feed. */
const FIXTURE = (scenario) => {
  const mb = (n) => n * 1024;
  const proc = (pid, ppid, role, label, cpu, ws, priv, extra = {}) => ({ pid, ppid, role, label, job: null, session_id: null, name: null, pane: false, cpu_ms: cpu, rss_kb: mb(ws), private_kb: mb(priv), elapsed_s: 3600, ...extra });
  const processes = [
    proc(100, 1, "launcher", "launcher", 9000, 104, 40),
    proc(110, 100, "webview", "WebView2", 1000, 102, 30),
    proc(111, 110, "webview", "WebView2 renderer", 64000, 330, 303),
    proc(112, 110, "webview", "WebView2 gpu-process", 21000, 90, 476),
    proc(120, 100, "attach", "claude attach a4a4f6ae", 600, 40, 252, { job: "a4a4f6ae", pane: true }),
    proc(130, 90, "background", "background a4a4f6ae", 90000, 250, 912, { job: "a4a4f6ae", pane: true, name: "alpha" }),
    proc(90, 4, "daemon", "Claude Code daemon", 7000, 103, 533),
  ];
  const at = (now, s) => new Date(now - s * 1000).toISOString();
  const line = (now, s, k, f) => ({ t: at(now, s - 2), k, at: at(now, s), ...f });
  // the recorder's lines happened once: a later poll reads them with the times they had (a poll that
  // dated them anew read them as new ones, ×6 for ×3 when two polls came before the read on a busy PC)
  let first = null;
  const ring = (polled) => {
    const now = (first ??= polled);
    const base = [line(now, 50, "main-slow", { ms: 260 }), line(now, 40, "proc", { spawns: 2, every_s: 30 }), line(now, 10, "proc", { spawns: 1, every_s: 30 })];
    if (scenario === "flags")
      return [
        ...base,
        line(now, 31, "main-slow", { ms: 2600 }),
        line(now, 20, "ipc-slow", { cmd: "git_status_dir", ms: 3834 }),
        line(now, 19.95, "ipc-slow", { cmd: "list_active_sessions", ms: 3100 }),
        line(now, 19.9, "ipc-slow", { cmd: "session_changes", ms: 1527 }),
        line(now, 25, "proc", { spawns: 14, every_s: 30 }),
        line(now, 5, "proc", { spawns: 9, every_s: 30 }),
        line(now, 19.8, "long-frame", { ms: 260, input_ms: 300 }),
        line(now, 44, "long-frame", { ms: 120 }),
      ];
    if (scenario === "folded") return [...base, line(now, 400, "main-slow", { ms: 700 }), line(now, 200, "main-slow", { ms: 900 }), line(now, 20, "main-slow", { ms: 640 })];
    return base;
  };
  // CPU time grows with the clock at 28.11's shares of a core (the Timeline differentiates it)
  const share = { 100: 0.012, 110: 0.01, 111: 0.18, 112: 0.06, 120: 0.006, 130: 0.09, 90: 0.005 };
  const withCpu = (now) => processes.map((p) => ({ ...p, cpu_ms: p.cpu_ms + Math.round((now % 1e9) * (share[p.pid] ?? 0)) }));
  window.__mockProfilerSnapshot = (now) => ({ supported: true, note: null, sampled_at_ms: now, cost_ms: 31, launcher_pid: 100, recorder: true, ring_minutes: 10, processes: withCpu(now), ring: ring(now), native_windows: 6 });
  window.__profilerFeed = () => {
    const now = Date.now();
    for (let i = 30; i >= 1; i--) {
      const slow = scenario === "flags" && i === 20;
      window.__mockEmit("lc-profiler-ipc", {
        at: now - i * 1000, ms: 1000, total: 6,
        commands: [
          { cmd: "session_last_lines", count: 3, p50: 4, p95: 21, max: slow ? 3834 : 30 + (i % 7) * 9 },
          { cmd: "git_status_dir", count: 1, p50: 190, p95: 344, max: 344 },
        ],
      });
    }
  };
};

const openProfiler = async (p, theme, scenario) => {
  if (scenario) await p.addInitScript(FIXTURE, scenario);
  await p.goto(`${URL_}?profiler=1`, { waitUntil: "load" });
  await settle(p, 500);
  await p.evaluate((t) => {
    if (t === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, theme);
  await p.locator("[data-testid='profiler-window']").waitFor();
  if (scenario) {
    await p.evaluate(() => window.__profilerFeed());
    await settle(p, 300);
  }
};

const THEMES = [["dark", "win"], ["light", "win"], ["dark", "mac"], ["light", "mac"]];

for (const [theme, platform] of THEMES) {
  // B691.7: Processes - the tree, the page selected, its memory by part (Windows) or the note (the Mac)
  await step(`691-profiler-processes-${platform}-${theme}`, {
    width: 1400, height: 900, theme, platform,
    drive: async (p) => {
      if (platform === "win")
        await p.addInitScript(() => {
          window.__mockPageMemory = { supported: true, note: null, collected: false, took_ms: 38, nodes: 11262, documents: 3, listeners: 2210, js_used_kb: 45056, js_total_kb: 51200, embedder_kb: 97280, backing_kb: 2048 };
        });
      await openProfiler(p, theme, "none");
      await p.locator("[data-testid='profiler-tab-processes']").click();
      await settle(p, 1800); // the second snapshot: CPU per process
      const shown = await p.evaluate(() => ({
        rows: [...document.querySelectorAll("[data-testid='profiler-processes'] tbody tr")].map((r) => r.firstElementChild.textContent),
        selected: document.querySelector("[data-testid='profiler-processes'] tr.sel")?.firstElementChild.textContent ?? null,
        cpu: document.querySelector("[data-testid='profiler-processes'] tr.sel td.r")?.textContent ?? "",
        parts: [...document.querySelectorAll("[data-testid='profiler-memory-parts'] li")].map((l) => l.textContent),
        windowsOnly: !!document.querySelector("[data-testid='profiler-windows-only']"),
        report: !!document.querySelector("[data-testid='profiler-report-odd']"),
        mainShell: !!document.querySelector(".lc-grid"),
      }));
      const fail = (why) => { throw new Error(`b691.7: ${why}: ${JSON.stringify(shown)}`); };
      if (shown.mainShell || !shown.report) fail("not the profiler window");
      for (const want of ["Mizar", "WebView2 · page (the main window)", "Panes", "claude attach", "Claude Code background session", "Claude Code daemon"])
        if (!shown.rows.includes(want)) fail(`no row ${want}`);
      if (shown.selected !== "WebView2 · page (the main window)") fail("the page is not selected first");
      if (!/%$/.test(shown.cpu)) fail("no CPU for the page");
      if (platform === "win" && (shown.parts.length !== 4 || shown.windowsOnly)) fail("not the memory by part");
      if (platform === "mac" && (!shown.windowsOnly || shown.parts.length)) fail("the Mac does not say what is Windows-only");
    },
  });

  // B691.6: the Timeline - the tracks drawn, a click on the stall's second shows its IPC table
  await step(`691-profiler-timeline-${platform}-${theme}`, {
    width: 1400, height: 900, theme, platform,
    drive: async (p) => {
      await openProfiler(p, theme, "flags");
      await p.locator("[data-testid='profiler-tab-timeline']").click();
      await settle(p, 1800); // the second snapshot (CPU is the difference of two)
      await p.evaluate(() => window.__profilerFeed());
      await settle(p, 300);
      // the stall's second is 20 s before the end: x on the 5-minute strip, in the canvas's own pixels
      const box = await p.locator("[data-testid='profiler-canvas-ipc']").boundingBox();
      const strip = await p.locator("[data-testid='profiler-strip']").evaluate((el) => ({ left: el.getBoundingClientRect().left, scroll: el.scrollLeft, width: el.scrollWidth }));
      const xInCanvas = box.width * (1 - 20 / 300);
      await p.mouse.click(box.x + xInCanvas, box.y + box.height / 2);
      await settle(p, 300);
      const shown = await p.evaluate(() => ({
        canvases: [...document.querySelectorAll("[data-testid^='profiler-canvas-']")].map((c) => c.getAttribute("data-testid").slice(16)),
        drawn: (() => {
          const c = document.querySelector("[data-testid='profiler-canvas-cpu']");
          const d = c.getContext("2d").getImageData(c.width - 200, 0, 200, c.height).data;
          let n = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
          return n;
        })(),
        atEnd: (() => { const s = document.querySelector("[data-testid='profiler-strip']"); return s.scrollLeft + s.clientWidth >= s.scrollWidth - 4; })(),
        rows: [...document.querySelectorAll("[data-testid='profiler-moment-table'] tbody tr")].map((r) => r.firstElementChild.textContent),
        report: !!document.querySelector("[data-testid='profiler-report-moment']"),
      }));
      const fail = (why) => { throw new Error(`b691.6: ${why}: ${JSON.stringify({ shown, strip })}`); };
      if (shown.canvases.join() !== "cpu,lag,ipc,frames,ram") fail("not the five tracks");
      if (!shown.atEnd) fail("the strip does not open at now");
      if (shown.drawn < 50) fail("the CPU track is not drawn");
      if (!shown.rows.includes("session_last_lines") || !shown.report) fail("no moment table under the click");
    },
  });

  // B691.8: Report on a flag - the one-line field under the tabs, prefilled with the flag's words;
  // Write report goes through write_report with the JSON beside it
  for (const stage of ["field", "written"]) {
    await step(`691-profiler-report-${stage}-${platform}-${theme}`, {
      width: 1400, height: 900, theme, platform,
      drive: async (p) => {
        await openProfiler(p, theme, "flags");
        await p.locator("[data-testid='profiler-flag'][data-kind='ipc-stall'] [data-testid='profiler-flag-report']").click();
        await settle(p, 200);
        if (stage === "written") {
          await p.locator("[data-testid='profiler-report-words']").fill("the window froze while I typed");
          await p.locator("[data-testid='profiler-report-write']").click();
          await settle(p, 300);
        }
        const shown = await p.evaluate(() => ({
          field: !!document.querySelector("[data-testid='profiler-report-field']"),
          words: document.querySelector("[data-testid='profiler-report-words']")?.value ?? null,
          focused: document.activeElement?.getAttribute("data-testid") ?? null,
          written: document.querySelector("[data-testid='profiler-report-written']")?.textContent ?? null,
          stem: window.__mockLastReport?.stem ?? null,
          json: window.__mockLastReport?.attachment ? Object.keys(JSON.parse(window.__mockLastReport.attachment)) : null,
        }));
        const fail = (why) => { throw new Error(`b691.8 ${stage}: ${why}: ${JSON.stringify(shown)}`); };
        if (stage === "field") {
          if (!shown.field || !/^3 IPC calls ended together/.test(shown.words ?? "") || shown.focused !== "profiler-report-words") fail("no prefilled field with the focus");
        } else {
          if (!/profiler-ipc-stall\.md/.test(shown.written ?? "")) fail("not written as <stamp>-profiler-ipc-stall.md");
          if (!/^\d{4}-\d{2}-\d{2}-\d{4}-profiler-ipc-stall$/.test(shown.stem ?? "")) fail("the stem");
          for (const k of ["recorder", "processes", "page_memory", "flags", "ipc"]) if (!shown.json?.includes(k)) fail(`the JSON has no ${k}`);
        }
      },
    });
  }

  // B691.5: the Overview, the opening view
  for (const scenario of ["none", "flags", "folded"]) {
    await step(`691-profiler-overview-${scenario}-${platform}-${theme}`, {
      width: 1400, height: 900, theme, platform,
      drive: async (p) => {
        await openProfiler(p, theme, scenario);
        const shown = await p.evaluate(() => ({
          selected: document.querySelector("[data-testid='profiler-tab-overview']")?.getAttribute("aria-selected"),
          tiles: [...document.querySelectorAll("[data-testid^='profiler-tile-']")].map((t) => `${t.getAttribute("data-testid").slice(14)}:${t.getAttribute("data-state")}`),
          flags: [...document.querySelectorAll("[data-testid='profiler-flag']")].map((f) => f.getAttribute("data-kind")),
          folded: document.querySelector("[data-testid='profiler-flag-folded']")?.textContent ?? null,
          count: document.querySelector("[data-testid='profiler-flag-count']")?.textContent ?? null,
          none: !!document.querySelector("[data-testid='profiler-no-flags']"),
          mainShell: !!document.querySelector(".lc-grid"),
        }));
        const fail = (why) => { throw new Error(`b691.5 ${scenario}: ${why}: ${JSON.stringify(shown)}`); };
        if (shown.selected !== "true") fail("the profiler does not open on Overview");
        if (shown.mainShell) fail("the main shell mounted");
        if (shown.tiles.length !== 4) fail("not four tiles");
        if (scenario === "none") {
          if (!shown.none || shown.flags.length || shown.count) fail("flags with nothing marked");
          if (shown.tiles.some((t) => !t.endsWith(":good"))) fail("a tile is not good");
        }
        if (scenario === "flags") {
          if (shown.flags.length !== 4 || shown.count !== "4flags") fail("not the four flags (a stall, a late main thread, churn, a long frame after a click)");
          if (!shown.tiles.includes("ipc:stall") || !shown.tiles.includes("responsiveness:stall") || !shown.tiles.includes("processes:rising")) fail("the tiles do not show the stall");
        }
        if (scenario === "folded") {
          if (shown.flags.length !== 1 || shown.folded !== "×3" || shown.count !== "1flag") fail("not one folded flag");
        }
      },
    });
  }
}
