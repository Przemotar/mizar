#!/usr/bin/env node
// Security review 27.11 (artifact preview, analysis only): what a stricter preview CSP would do to the
// HTML artifacts this machine's sessions really published. Results: docs/research/2026-11-27-artifact-preview-csp.md.
//
//   node scripts/probes/preview-csp-measure.mjs <out dir> [chrome executable]
//
// 1. Collects every local .html file an `Artifact` tool call names in ~/.claude/projects transcripts
//    and that still exists.
// 2. Serves each one the way the `lcpreview` scheme does (the page alone, any other path 404, the CSP
//    as a response header) and loads it in Chrome (the engine of WebView2) under three policies:
//    `today` (PREVIEW_CSP, session_artifacts.rs), `none` (the reviewers' fix: no network at all) and
//    `allow` (no network but the script / style / font hosts Claude's own artifact rules name).
// 3. Writes <out dir>/results.json (per page: bytes, the outside hosts each policy reached, CSP
//    violations, page errors, the body text length) and the screenshots of the pages that look
//    different. The pages are the user's own: nothing here is committed or sent anywhere.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const OUT = path.resolve(process.argv[2] ?? "preview-csp-out");
const CHROME =
  process.argv[3] ??
  (process.platform === "win32"
    ? "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"
    : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });

// ---------------------------------------------------------------- 1. the pages
const files = new Set();
function scan(p) {
  let text;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch {
    return;
  }
  if (!text.includes('"name":"Artifact"')) return;
  for (const line of text.split("\n")) {
    if (!line.includes('"name":"Artifact"')) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    for (const b of rec?.message?.content ?? []) {
      const fp = b?.type === "tool_use" && b.name === "Artifact" ? b.input?.file_path : null;
      if (typeof fp === "string" && /\.html?$/i.test(fp) && fs.existsSync(fp)) files.add(path.resolve(fp));
    }
  }
}
function walk(d, depth = 0) {
  if (depth > 3 || !fs.existsSync(d)) return;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, depth + 1);
    else if (e.name.endsWith(".jsonl")) scan(p);
  }
}
walk(path.join(os.homedir(), ".claude", "projects"));

// ---------------------------------------------------------------- 2. the policies
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups";
const LIBS =
  "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com";
const POLICIES = {
  today: SANDBOX,
  none: `${SANDBOX}; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'`,
  allow: `${SANDBOX}; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${LIBS}; style-src 'unsafe-inline' ${LIBS} https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com ${LIBS}; img-src data: blob:; connect-src 'none'; form-action 'none'`,
};

let current = null;
const server = http.createServer((req, res) => {
  if (req.url !== "/page" || !current) {
    res.writeHead(404);
    res.end("not admitted");
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": POLICIES[current.policy],
    "Cache-Control": "no-store",
  });
  res.end(current.bytes);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const browser = await chromium.launch({ executablePath: CHROME, headless: true });

// ---------------------------------------------------------------- 3. the run
const results = [];
let i = 0;
for (const file of files) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    continue; // a temp page deleted meanwhile
  }
  const row = { i, bytes: bytes.length, by: {} };
  const pngs = {};
  for (const policy of Object.keys(POLICIES)) {
    current = { policy, bytes };
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const page = await ctx.newPage();
    const hosts = {};
    const violations = [];
    const errors = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.hostname !== "127.0.0.1" && /^(https?|wss?):$/.test(u.protocol)) hosts[u.hostname] = (hosts[u.hostname] ?? 0) + 1;
    });
    page.on("console", (m) => {
      if (/Content Security Policy/i.test(m.text())) violations.push(m.text().slice(0, 240));
    });
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
    await page.goto(`http://127.0.0.1:${port}/page`, { waitUntil: "load", timeout: 15000 }).catch((e) => errors.push(`load: ${e.message}`));
    await page.waitForTimeout(1500);
    pngs[policy] = await page.screenshot({ type: "png" }).catch(() => null);
    const text = await page.evaluate(() => document.body?.innerText?.length ?? 0).catch(() => -1);
    // a violation for a file next to the page is no loss: lcpreview serves the page alone (404)
    const outside = violations.filter((v) => /^(Loading|Connecting)[^']*'https?:\/\/(?!127\.0\.0\.1)/.test(v));
    row.by[policy] = { hosts, violations: violations.length, outsideViolations: outside.length, errors: errors.length, text };
    await ctx.close();
  }
  const same = (a, b) => !!a && !!b && a.length === b.length && a.equals(b);
  row.lookSameNone = same(pngs.today, pngs.none);
  row.lookSameAllow = same(pngs.today, pngs.allow);
  if (!row.lookSameNone || !row.lookSameAllow)
    for (const [p, png] of Object.entries(pngs)) if (png) fs.writeFileSync(path.join(OUT, "shots", `${i}-${p}.png`), png);
  results.push(row);
  i++;
}
await browser.close();
server.close();
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 1));

// ---------------------------------------------------------------- the summary
const reached = (p) => {
  const n = {};
  for (const r of results) for (const h of Object.keys(r.by[p].hosts)) n[h] = (n[h] ?? 0) + 1;
  return n;
};
const lost = (p) => {
  const n = {};
  for (const r of results) for (const h of Object.keys(r.by.today.hosts)) if (!r.by[p].hosts[h]) n[h] = (n[h] ?? 0) + 1;
  return n;
};
console.log(`pages: ${results.length}; reaching an outside host today: ${results.filter((r) => Object.keys(r.by.today.hosts).length).length}`);
console.log(`hosts reached today (pages): ${JSON.stringify(reached("today"))}`);
for (const p of ["none", "allow"]) {
  const blank = results.filter((r) => r.by.today.text > 0 && r.by[p].text === 0).length;
  const shrunk = results.filter((r) => r.by[p].text < r.by.today.text * 0.75).length;
  console.log(
    `${p}: outside hosts lost (pages) ${JSON.stringify(lost(p))}; pages with an outside violation ${results.filter((r) => r.by[p].outsideViolations).length}; new page errors ${results.filter((r) => r.by[p].errors > r.by.today.errors).length}; text gone ${blank}; text cut by a quarter or more ${shrunk}`,
  );
}
