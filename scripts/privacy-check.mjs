#!/usr/bin/env node
// B612: privacy you can check, the parts that live outside the Rust tests (src-tauri/src/net_allow.rs
// holds the host list and fails on a new host or a new way out of the process). This gate fails on:
//   1. an analytics / crash-reporting / telemetry SDK among the dependencies (package.json, Cargo.lock);
//   2. the window's code reaching the network itself (fetch / sendBeacon / WebSocket / EventSource to a
//      URL), outside the tests;
//   3. README's Privacy section missing a host Mizar contacts, or its "Files Mizar reads" table.
// Runs in `pnpm verify` (so in release-check). Usage: node scripts/privacy-check.mjs
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isTestPath, repoFiles } from "./repo-files.mjs";

const fail = (text) => {
  throw new Error(`privacy-check: ${text}`);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// 1. SDKs that send usage, crashes or events somewhere
const SDK = /^(@?sentry|@sentry\/|posthog|mixpanel|amplitude|@amplitude\/|@segment\/|analytics-node|react-ga|ga-4-react|gtag|@datadog\/|datadog|bugsnag|@bugsnag\/|rollbar|logrocket|hotjar|@fullstory\/|newrelic|@newrelic\/|honeybadger|@honeybadger-io\/|aptabase|@aptabase\/|tauri-plugin-aptabase|opentelemetry-otlp|@opentelemetry\/exporter|appsignal|@vercel\/analytics|plausible|umami)/i;

export function sdkHits(pkgJson, cargoLock) {
  const hits = [];
  const pkg = JSON.parse(pkgJson);
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const name of Object.keys(pkg[field] ?? {})) if (SDK.test(name)) hits.push(`package.json ${field}: ${name}`);
  }
  for (const m of cargoLock.matchAll(/^name = "([^"]+)"/gm)) if (SDK.test(m[1])) hits.push(`Cargo.lock: ${m[1]}`);
  return hits;
}

// 2. the page going out by itself (its CSP blocks it too: net_allow.rs's test pins connect-src)
const OUT = /\b(fetch\(\s*["'`]https?:|navigator\.sendBeacon\(|new WebSocket\(|new EventSource\()/;

export function pageOutbound(lines) {
  return lines.flatMap((line, i) => (OUT.test(line) && !line.trim().startsWith("//") ? [i + 1] : []));
}

/** The window's code: src/ TypeScript, tests left out (repo-files.mjs). */
const pageFiles = () => (repoFiles(ROOT) ?? fail("git ls-files failed: the page's files could not be listed")).filter((f) => f.startsWith("src/") && /\.tsx?$/.test(f) && !isTestPath(f));

// 3. README says which hosts and which files
export function readmeProblems(readme, netAllowRs) {
  const problems = [];
  const start = readme.indexOf("## Privacy");
  if (start < 0) return { problems: ["README.md has no Privacy section"], hosts: [] };
  const end = readme.indexOf("\n## ", start + 3);
  const section = readme.slice(start, end < 0 ? undefined : end);
  const list = netAllowRs.match(/OUTBOUND[^=]*=\s*&\[([\s\S]*?)\n\];/)?.[1] ?? "";
  const hosts = [...list.matchAll(/\(\s*"([a-z0-9.-]+)",/g)].map((m) => m[1]);
  if (hosts.length === 0) problems.push("net_allow.rs: no host list found");
  for (const h of hosts) if (!section.includes(h)) problems.push(`README Privacy section does not name ${h} (net_allow.rs OUTBOUND)`);
  if (!/Files Mizar reads/.test(section) || !/\|\s*What leaves/.test(section)) problems.push("README Privacy section: the 'Files Mizar reads' table is missing");
  return { problems, hosts };
}

function main() {
  const problems = sdkHits(read("package.json"), read("src-tauri/Cargo.lock"));
  for (const f of pageFiles()) {
    const lines = read(f).split("\n");
    for (const n of pageOutbound(lines)) problems.push(`${f}:${n}: the page reaches the network: ${lines[n - 1].trim()}`);
  }
  const r = readmeProblems(read("README.md"), read("src-tauri/src/net_allow.rs"));
  return { problems: [...problems, ...r.problems], hosts: r.hosts };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { problems, hosts } = main();
  if (problems.length) {
    console.error(`privacy-check: ${problems.length} problem(s)\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`✓ privacy-check: no analytics SDK, the page does not reach the network, README names ${hosts.length} host(s) and the files read`);
}
