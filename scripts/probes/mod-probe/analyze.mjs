#!/usr/bin/env node
// B618 (measurement only): line up the three witnesses drive.py recorded for one session.
//
//   JITI_ALIAS={"@/":"<repo>/src/"} npx jiti scripts/probes/mod-probe/analyze.mjs <out>/<label>-<id> [--mod-log <file>] [--dump]
//   (jiti runs the TypeScript screen readers; the alias resolves their "@/" imports)
//
// The screen chunks are replayed through @xterm/headless at the pane's size, and after every chunk
// Mizar's own screen readers judge the screen: busy = `extractStatusFromLines` sees Claude Code's
// spinner, menu = `parseAuqMenu` sees a menu (a permission prompt here). Each change is stamped
// with the chunk's wall clock, the same clock the mod's log and the transcript follower use, so the
// table says, per moment, who saw it first and by how much.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import headless from "@xterm/headless";
import { extractStatusFromLines } from "../../../src/lib/pty-activity.ts";
import { parseAuqMenu } from "../../../src/lib/pty-auq.ts";

const args = process.argv.slice(2);
const base = args[0];
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const meta = JSON.parse(readFileSync(`${base}.marks.json`, "utf8"));
const chunks = readFileSync(`${base}.screen.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const here = dirname(fileURLToPath(import.meta.url));
const modLog = flag("--mod-log") ?? join(here, "plugin", "out", `${meta.session}.jsonl`);
const mod = existsSync(modLog) ? readFileSync(modLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

const term = new headless.Terminal({ cols: meta.cols, rows: meta.rows, allowProposedApi: true, scrollback: 2000 });
const drain = () => new Promise((r) => term.write("", r));
const screen = () => {
  const buf = term.buffer.active;
  const lines = [];
  for (let r = buf.baseY; r < buf.baseY + term.rows; r++) lines.push(buf.getLine(r)?.translateToString(true) ?? "");
  return lines;
};

const screenEvents = [];
let busy = false;
let menu = false;
let interrupted = false;
const dumps = [];
const dumpAt = args.includes("--dump") ? meta.marks.map((m) => m.t) : [];
let di = 0;
for (const c of chunks) {
  while (di < dumpAt.length && dumpAt[di] <= c.t) {
    dumps.push({ t: dumpAt[di], mark: meta.marks[di].mark, lines: screen() });
    di++;
  }
  term.write(Buffer.from(c.b64, "base64"));
  await drain();
  const lines = screen();
  const nowBusy = extractStatusFromLines(lines) !== null;
  const nowMenu = parseAuqMenu(lines) !== null;
  const nowInterrupted = lines.some((l) => /Interrupted/.test(l));
  if (nowBusy !== busy) screenEvents.push({ t: c.t, ev: nowBusy ? "screen.busy" : "screen.idle" });
  if (nowMenu !== menu) screenEvents.push({ t: c.t, ev: nowMenu ? "screen.menu" : "screen.menu-gone" });
  if (nowInterrupted && !interrupted) screenEvents.push({ t: c.t, ev: "screen.interrupted" });
  busy = nowBusy;
  menu = nowMenu;
  interrupted = nowInterrupted;
}
while (di < dumpAt.length) {
  dumps.push({ t: dumpAt[di], mark: meta.marks[di].mark, lines: screen() });
  di++;
}

const txEvents = meta.transcript
  .filter((x) => x.type === "assistant" || x.type === "user" || (x.type === "system" && x.subtype))
  .map((x) => ({ t: x.t, ev: `transcript.${x.type}${x.subtype ? "." + x.subtype : ""}${x.stop ? "." + x.stop : ""}${x.kinds?.includes("tool_use") ? ".tool_use" : ""}${x.kinds?.includes("tool_result") ? ".tool_result" : ""}` }));
const all = [
  ...meta.marks.map((m) => ({ t: m.t, ev: `drive.${m.mark}` })),
  ...mod.map((m) => ({ t: m.t, ev: `mod.${m.ev}${m.decision ? "." + m.decision : ""}${m.reason ? "." + m.reason : ""}${m.kind ? "." + m.kind : ""}`, selfMs: m.selfMs })),
  ...screenEvents,
  ...txEvents,
].sort((a, b) => a.t - b.t);
const t0 = meta.marks[0].t;
for (const e of all) console.log(`${String(e.t - t0).padStart(7)} ms  ${e.ev}${e.selfMs ? `  (hook ${e.selfMs} ms)` : ""}`);
for (const d of dumps) {
  console.log(`\n=== screen at ${d.mark} (+${d.t - t0} ms) ===`);
  d.lines.forEach((l) => l.trim() && console.log(`  |${l}`));
}
