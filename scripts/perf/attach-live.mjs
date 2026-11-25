#!/usr/bin/env node
// B380: profile a running Mizar window, read-only. Start the app with MIZAR_CDP_PORT=<port>
// (Windows), then:
//
//   node scripts/perf/attach-live.mjs --port 9229 --seconds 20 --out <dir>
//
// It attaches over the DevTools protocol, records a CPU profile and the long tasks for the given
// seconds, reads the JS heap and DOM size, and writes <dir>/live-<stamp>.cpuprofile (opens in
// Chrome DevTools > Performance) plus a summary: the top functions by self time. It never clicks,
// types, reloads or evaluates anything that changes the page.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const port = Number(arg("port", process.env.MIZAR_CDP_PORT ?? process.env.COORBIT_CDP_PORT ?? "9229"));
const seconds = Number(arg("seconds", "20"));
const out = arg("out", ".");
mkdirSync(out, { recursive: true });

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const page = browser.contexts().flatMap((c) => c.pages())[0];
if (!page) throw new Error(`no page behind 127.0.0.1:${port}`);
const cdp = await page.context().newCDPSession(page);

await cdp.send("Performance.enable");
const before = await cdp.send("Performance.getMetrics");
// Long tasks, observed in the page; the observer only reads timings.
await page.evaluate(() => {
  window.__b380LongTasks = [];
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) window.__b380LongTasks.push({ start: Math.round(e.startTime), ms: Math.round(e.duration) });
  }).observe({ type: "longtask", buffered: false });
});
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
await cdp.send("Profiler.start");
await new Promise((r) => setTimeout(r, seconds * 1000));
const { profile } = await cdp.send("Profiler.stop");
const after = await cdp.send("Performance.getMetrics");
const longTasks = await page.evaluate(() => window.__b380LongTasks ?? []);
const dom = await page.evaluate(() => ({ nodes: document.getElementsByTagName("*").length, panes: document.querySelectorAll("[data-testid='pane-shell'], .lc-pane").length }));

const metric = (m, k) => m.metrics.find((x) => x.name === k)?.value ?? 0;
const delta = (k) => metric(after, k) - metric(before, k);

// Self time per function from the sampled profile.
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const self = new Map();
const dt = profile.timeDeltas ?? [];
profile.samples.forEach((id, i) => {
  const n = byId.get(id);
  const f = n.callFrame;
  const key = `${f.functionName || "(anonymous)"}  ${f.url.split("/").pop()}:${f.lineNumber + 1}`;
  self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
});
const total = [...self.values()].reduce((a, b) => a + b, 0);
const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(join(out, `live-${stamp}.cpuprofile`), JSON.stringify(profile));
const lines = [
  `Mizar live profile, ${seconds} s at 127.0.0.1:${port} (${stamp})`,
  `script ${delta("ScriptDuration").toFixed(2)} s, layout ${delta("LayoutDuration").toFixed(2)} s (${delta("LayoutCount")} layouts), style ${delta("RecalcStyleDuration").toFixed(2)} s (${delta("RecalcStyleCount")})`,
  `task ${delta("TaskDuration").toFixed(2)} s of ${seconds} s; JS heap ${(metric(after, "JSHeapUsedSize") / 1e6).toFixed(0)} MB of ${(metric(after, "JSHeapTotalSize") / 1e6).toFixed(0)} MB; DOM ${dom.nodes} nodes, ${metric(after, "JSEventListeners")} listeners`,
  `long tasks: ${longTasks.length}, ${longTasks.reduce((a, t) => a + t.ms, 0)} ms, worst ${Math.max(0, ...longTasks.map((t) => t.ms))} ms`,
  "",
  "top self time (ms, % of samples):",
  ...top.map(([k, ms]) => `${ms.toFixed(0).padStart(7)}  ${((ms / total) * 100).toFixed(1).padStart(5)} %  ${k}`),
];
writeFileSync(join(out, `live-${stamp}.txt`), lines.join("\n"));
console.log(lines.join("\n"));
await cdp.detach();
// Disconnect only: closing a connectOverCDP browser would end the owner's window.
await browser.close().catch(() => {});
