// B520: show the rendering corpus (tests/fixtures/render-corpus.md) in the INSTALLED Claude Code and
// save what it draws, as the reference the pane's rendering is compared with
// (src/components/claude/__tests__/RenderCorpus.b520.test.tsx).
//
// No tokens: the corpus is written as the assistant reply of a synthetic transcript and the session
// is only RESUMED (nothing is sent). Run from a scratch folder that has the two dependencies, as the
// cc-update probe (.claude/skills/cc-update/SKILL.md step 4):
//   npm i @lydell/node-pty @xterm/headless
//   node <repo>/scripts/render-corpus-probe.mjs <repo>/tests/fixtures/pty-screens
// Writes render-corpus-cc<version>-<cols>.dump.txt (the whole buffer, scrollback included). The
// throwaway folder and its transcript folder are removed afterwards; CLAUDE* variables are dropped.
import pty from "@lydell/node-pty";
import xh from "@xterm/headless";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.resolve(process.argv[2] ?? "render-corpus-out");
fs.mkdirSync(out, { recursive: true });
const COLS = Number(process.env.COLS ?? 100);
const ROWS = 50;
const corpus = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "render-corpus.md"), "utf8");

const exe = process.platform === "win32" ? "claude.exe" : "claude";
const bin = process.env.CC_BIN ?? path.join(os.homedir(), ".local", "bin", exe);
const version = execFileSync(bin, ["--version"], { encoding: "utf8" }).trim().split(" ")[0];
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cc-corpus-")));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE")));

// the transcript: one user line, one assistant reply carrying the corpus
const projects = path.join(os.homedir(), ".claude", "projects");
const slugDir = path.join(projects, work.replace(/[^a-zA-Z0-9]/g, "-"));
fs.mkdirSync(slugDir, { recursive: true });
const sessionId = randomUUID();
const u1 = randomUUID();
const a1 = randomUUID();
const now = new Date().toISOString();
const base = { isSidechain: false, userType: "external", entrypoint: "cli", cwd: work, sessionId, version };
const records = [
  { ...base, parentUuid: null, type: "user", uuid: u1, timestamp: now, message: { role: "user", content: "Show the rendering corpus." } },
  {
    ...base,
    parentUuid: u1,
    type: "assistant",
    uuid: a1,
    timestamp: now,
    message: { id: `msg_${a1.replace(/-/g, "")}`, type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: corpus }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
  },
];
fs.writeFileSync(path.join(slugDir, `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");

const term = new xh.Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 5000 });
const p = pty.spawn(bin, ["--settings", JSON.stringify({ tui: "default" }), "--resume", sessionId], { cols: COLS, rows: ROWS, cwd: work, env, name: "xterm-256color" });
p.onData((d) => term.write(d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const all = () => {
  const b = term.buffer.active;
  const lines = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n");
};
let ok = false;
for (let t = Date.now(); Date.now() - t < 60_000; await sleep(500)) {
  if (all().includes("R14 Inline HTML")) {
    ok = true;
    break;
  }
}
await sleep(2000);
// Only the conversation: the banner (plan, folder) and the composer with the status line below it
// carry the owner's account, so the dump runs from the prompt line to the composer's top rule.
const lines = all().split("\n");
const from = lines.findIndex((l) => l.includes("Show the rendering corpus."));
const to = lines.findLastIndex((l) => /^─{20,}/.test(l));
const rule = lines.slice(0, to).findLastIndex((l) => /^─{20,}/.test(l));
const text = lines.slice(Math.max(0, from), rule > from ? rule : to).join("\n").replace(/\s+$/, "");
const name = `render-corpus-cc${version}-${COLS}.dump.txt`;
const head = `# surface:    render corpus (tests/fixtures/render-corpus.md) as Claude Code draws it on --resume\n# cc-version: ${version}\n# captured:   ${now.slice(0, 10)}, scripts/render-corpus-probe.mjs (live PTY ${COLS}x${ROWS}, classic renderer, whole buffer)\n---\n`;
if (ok) fs.writeFileSync(path.join(out, name), head + text + "\n");
console.log(ok ? `render-corpus probe: wrote ${path.join(out, name)}` : `render-corpus probe: the corpus did not appear in 60 s; screen:\n${text.slice(-3000)}`);

p.write("\x03");
await sleep(300);
p.write("\x03");
await sleep(1500);
try {
  p.kill();
} catch {
  // already gone after the two Ctrl+C
}
await sleep(500);
fs.rmSync(slugDir, { recursive: true, force: true });
fs.rmSync(work, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
