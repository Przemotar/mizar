#!/usr/bin/env node
// s836 point A — THE GATE FOR THE REGRESSION THAT SHIPPED.
//
// What happened: after the s836 merge the owner's messages stopped leaving the rich composer. The
// backend's readiness gate parses claude's SCREEN to decide whether a submit may be written, and
// it split that screen with `str::lines()`. Claude Code paints its alternate screen with CR +
// cursor moves and NO line feeds, so the gate saw one row, never found the composer, and refused
// every message - on a fresh session and on a `--resume` alike. Six unit tests were green the
// whole time, because their fixtures were hand-written with `\n` between the rows.
//
// THE LESSON THIS FILE ENCODES: a screen-parsing gate must be checked against the screen the
// INSTALLED `claude` actually paints, not against a fixture someone typed. So this probe boots the
// real CLI under a real PTY and asserts the three facts the Rust gate depends on:
//
//   1. rows arrive CR-separated (the whole screen is one LF-free blob);
//   2. the composer row is `\u{276f}` + U+00A0 (menu rows and transcript echoes use a plain space);
//   3. a statusline row is on screen (the gate's second ready signal).
//
// It also re-checks the CHECKED-IN fixtures (`src-tauri/tests/fixtures/pty-screens/*.txt`) against
// those same shapes, so the Rust unit tests cannot quietly drift away from the live binary.
//
// COST: booting `claude` and killing it sends NO message and spends no quota.
//
// The second half - "and the message is delivered and answered" - needs a live launcher with the
// UI driver armed AND spends a real turn, so it is opt-in (`--with-send`) and SKIPS with its
// precondition otherwise. Honesty rule 3 of the runner: nothing spends the owner's quota by
// default.
//
// Usage:
//   node e2e/resume-composer-probe.mjs                 the no-quota shape gate
//   node e2e/resume-composer-probe.mjs --with-send     + type into a live launcher's composer

import { spawnSync, spawn } from "node:child_process";
import { ccProjectSlug } from "./cc-project-slug.mjs";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { UiDriver } from "./ui-driver-client.mjs";
import { COMPOSER_SELECTOR } from "../src/lib/testids.ts";
import { authHeaders } from "./control-token.mjs";
import { naLabel, recorderNa } from "./verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const argv = process.argv.slice(2);
const WITH_SEND = argv.includes("--with-send");
/** Which directory the live boot happens in. A TRUSTED one reaches the composer; a fresh temp dir
 *  stops at the folder-trust dialog, which this probe reports honestly instead of passing on it. */
const DIR_ARG = (() => {
  const i = argv.indexOf("--dir");
  return i > -1 && argv[i + 1] ? argv[i + 1] : null;
})();
const PORT = Number(process.env.LC_HOOK_PORT ?? 1436);

let failures = 0;
let skipped = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
let notApplicable = 0;
/** Cannot run on this OS by design: neither a pass nor a skip (`e2e/verdict.mjs`). */
const na = (name, reason) => {
  notApplicable += 1;
  console.log(`  N/A   ${name} — ${naLabel(reason)}`);
};
const skip = (name, reason) => {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${reason}`);
};

/** The gate's own row rule, mirrored here ONLY to read a capture; the decision lives in Rust. */
const screenRows = (screen) => screen.split(/[\n\r]/);
const stripAnsi = (s) =>
  s
    // CSI ... final byte
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    // OSC ... BEL / ST
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    // two-char escapes
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b./g, "");

const hasComposerRow = (screen) =>
  screenRows(screen).some((l) => {
    const t = l.replace(/^[ \t]+/, "");
    // s836 point O: caret + NBSP (empty composer) OR caret + space + text (a composer HOLDING
    // text - typed, or Claude Code's dimmed suggestion). A MENU is caret + label with nothing
    // between them, and stays excluded. Mirrors `pty::has_composer_row`.
    const afterCaret = t.startsWith("❯") ? t.slice(1) : null;
    const composer =
      afterCaret !== null && (afterCaret.startsWith(" ") || afterCaret.startsWith(" "));
    return composer || t === ">" || t.startsWith("> ");
  });
/** Any dialog wearing the "Enter to confirm / Esc to cancel" footer - the shape the gate refuses. */
const isBlockingDialog = (screen) => {
  const squashed = screen.toLowerCase().replace(/\s+/g, "");
  return squashed.includes("entertoconfirm") && squashed.includes("esctocancel");
};
/** The dialog's own first bold line, for the report - never invented, sliced from the screen. */
const dialogTitle = (screen) => {
  const row = screenRows(screen).find((l) => l.trim().endsWith("?"));
  return row ? row.trim().slice(0, 80) : "a confirm dialog";
};
const hasStatuslineRow = (screen) =>
  screenRows(screen).some((l) => l.includes("shift+tab to cycle") || (l.includes("ctx:") && l.includes("%")));

/** Boot `claude` under a real PTY via `script`, capture what it paints, kill it. */
function captureClaudeScreen(cwd, extraArgs, seconds = 20) {
  // T1786 (s847): `script` is POSIX and Windows has no equivalent, so on Windows this probe used
  // to CRASH the whole acceptance run (`spawn script ENOENT`) after its fixture assertions had
  // already passed. T1856 row 6 (s850): an instrument this OS cannot have is N/A with its reason
  // (`e2e/verdict.mjs`), not a SKIP - a SKIP made every Windows acceptance red. Elsewhere a missing
  // `claude` stays a SKIP.
  const na = recorderNa(process.platform);
  if (na) return { na };
  const claude = spawnSync("which", ["claude"], { encoding: "utf8" }).stdout.trim();
  if (!claude) return { error: "`claude` is not on PATH" };
  const isMac = process.platform === "darwin";
  const cmd = `${claude} ${extraArgs.join(" ")}`;
  // `script` is how a plain child process gets a PTY without a native addon. macOS and Linux
  // spell it differently, and nothing else about this probe is platform-specific.
  const args = isMac ? ["-q", "/dev/null", claude, ...extraArgs] : ["-qec", cmd, "/dev/null"];
  const child = spawn("script", args, {
    cwd,
    // CLAUDE_CODE_* is scrubbed for the same reason the launcher scrubs it (T1415): inherited
    // markers make the child think it is a nested session and it stops writing a transcript.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE_CODE_"))),
      TERM: "xterm-256color",
    },
    // MEASURED: with the parent's stdin (a socket under a spawned probe) `script` dies with
    // "tcgetattr/ioctl: Operation not supported on socket" and captures 59 bytes of nothing.
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d.toString("utf8")));
  child.stderr.on("data", (d) => (out += d.toString("utf8")));
  return new Promise((resolve) => {
    setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ raw: out, screen: stripAnsi(out.slice(-8192)) });
    }, seconds * 1000);
  });
}

/** The newest transcript uuid for a directory, or null.
 *
 *  s841: the directory is REALPATH-ed first. Claude Code names its project folder after the path it
 *  resolved, so a session started in `/tmp/x` on macOS (where `/tmp` is a symlink) writes to
 *  `-private-tmp-x` while the launcher reports `working_dir: /tmp/x` - and this probe then reported
 *  "the message reached claude's own transcript: NO" for a message that was in it, answered.
 *  Measured 2026-09-15 22:54: marker `e2e-resume-probe 1789505679550` present in
 *  `~/.claude/projects/-private-tmp-mock-project-a/<session>.jsonl`, probe red. */
function newestTranscript(dir) {
  let resolved = dir;
  try {
    resolved = realpathSync(dir);
  } catch {
    // The directory may be gone by now; the un-resolved path is still the best guess.
  }
  const slug = ccProjectSlug(resolved);
  const projDir = join(process.env.HOME ?? "", ".claude", "projects", slug);
  if (!existsSync(projDir)) return null;
  const files = readdirSync(projDir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ f, m: statSync(join(projDir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  return files.length ? { id: files[0].f.replace(/\.jsonl$/, ""), path: join(projDir, files[0].f) } : null;
}

async function main() {
  console.log(`resume-composer probe — ${process.platform} · claude: ${spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout?.trim() || "NOT FOUND"}`);

  // ---- 1. the checked-in fixtures still describe a real screen
  const fixDir = join(ROOT, "src-tauri", "tests", "fixtures", "pty-screens");
  const fresh = join(fixDir, "fresh-composer-2.1.270.txt");
  const resumed = join(fixDir, "resumed-composer-2.1.270.txt");
  if (existsSync(fresh) && existsSync(resumed)) {
    const f = readFileSync(fresh, "utf8");
    const r = readFileSync(resumed, "utf8");
    check("fixture (fresh) has a composer row the gate can see", hasComposerRow(f));
    check("fixture (resumed) has a composer row the gate can see", hasComposerRow(r));
    check("fixture (fresh) carries the statusline signal", hasStatuslineRow(f));
    check(
      "fixtures are LF-free blobs, as measured — a `lines()` parser would see one row",
      f.split("\n").length <= 2 && r.split("\n").length <= 2,
      `fresh ${f.split("\n").length} LF-rows · resumed ${r.split("\n").length}`,
    );
  } else {
    check("the gate's fixtures exist", false, `missing under ${fixDir}`);
  }

  // ---- 1b. s836 point O: the resumed session that answered for an hour and still said BOOTING.
  const typed = join(fixDir, "composer-typed-text-2.1.270.txt");
  const delta = join(fixDir, "delta-only-tail-2.1.270.txt");
  const ghost = join(ROOT, "tests", "fixtures", "composer-ghost-text-2.1.270.raw");
  if (existsSync(typed) && existsSync(delta) && existsSync(ghost)) {
    const t = readFileSync(typed, "utf8");
    const d = readFileSync(delta, "utf8");
    const g = readFileSync(ghost, "utf8");
    check("fixture (composer holding text) reads as ready", hasComposerRow(t));
    check(
      "fixture (delta-only tail) carries NO ready signal - the screen the sticky flag exists for",
      !hasComposerRow(d) && !hasStatuslineRow(d),
    );
    const caret = g.indexOf("❯ ");
    check(
      "the ghost-text capture still shows the suggestion drawn DIM (SGR 2) after the caret",
      caret > -1 && g.slice(caret, caret + 12).includes("\u001b[2m"),
      caret > -1 ? JSON.stringify(g.slice(caret, caret + 20)) : "caret not found",
    );
  } else {
    check("s836 point O fixtures exist", false, `missing ${typed} / ${delta} / ${ghost}`);
  }

  // ---- 2. the LIVE cli still paints what the gate expects
  const dir = DIR_ARG ?? mkdtempSync(join(tmpdir(), "lc-resume-probe-"));
  const boot = await captureClaudeScreen(dir, [], 20);
  if (boot.na) {
    na("live `claude` boot screen", boot.na);
  } else if (boot.error) {
    skip("live `claude` boot screen", boot.error);
  } else if (isBlockingDialog(boot.screen)) {
    // The boot stopped on a dialog that owns the keyboard. Which one varies with the directory
    // (folder trust in a fresh dir; "Allow external CLAUDE.md file imports?" in this repo), and
    // that variety is the point: the gate recognises the SHAPE, and so does this check. A submit
    // here would answer the menu - the failure s836 point 15 was built for.
    check("live boot stopped on a confirm dialog (the gate must refuse this one)", true, dialogTitle(boot.screen));
    check("the dialog screen shows no composer row", !hasComposerRow(boot.screen));
    skip(
      "live `claude` composer + statusline rows",
      "the boot stopped on a confirm dialog, so no composer was drawn — rerun with `--dir <a folder whose dialogs you have already answered>` to gate the composer shapes against the live CLI",
    );
  } else {
    check("live `claude` draws a composer row the gate can see", hasComposerRow(boot.screen));
    check("live `claude` draws a statusline row", hasStatuslineRow(boot.screen));
    check(
      "the live screen is CR-separated (the defect that shipped)",
      boot.screen.split("\n").length <= 3,
      `${boot.screen.split("\n").length} LF-rows in the last 8 KB`,
    );
  }

  // ---- 3. a RESUMED session, which is where the owner hit it
  const t = newestTranscript(dir);
  if (!t) {
    skip(
      "live `claude --resume` screen",
      "no transcript exists for the probe's temp dir (creating one costs a model turn) — rerun with --with-send, or point the probe at a directory you have used",
    );
  } else {
    const res = await captureClaudeScreen(dir, ["--resume", t.id], 20);
    if (res.na) {
      na("live `claude --resume` draws a composer row the gate can see", res.na);
    } else if (res.error) {
      skip("live `claude --resume` draws a composer row the gate can see", res.error);
    } else {
      check("live `claude --resume` draws a composer row the gate can see", hasComposerRow(res.screen ?? ""));
    }
  }

  // ---- 4. delivery, end to end (opt-in: it spends a real turn)
  if (!WITH_SEND) {
    skip(
      "a composer message is delivered and answered",
      "costs a model turn and needs a launcher started with --audit-driver — rerun with --with-send",
    );
  } else {
    const drv = new UiDriver(PORT);
    const health = await drv.health();
    if (!health.armed) {
      skip("a composer message is delivered and answered", health.reason);
    } else {
      const marker = `e2e-resume-probe ${Date.now()}`;
      const typed = await drv.type(COMPOSER_SELECTOR, marker);
      check("composer accepted the text", typed.ok !== false, JSON.stringify(typed).slice(0, 120));
      const sent = await drv.key("Enter", [], COMPOSER_SELECTOR);
      check("Enter reached the composer", sent.ok !== false, JSON.stringify(sent).slice(0, 120));
      // The verdict is the TRANSCRIPT, not the DOM: an optimistic bubble is exactly what lied
      // during the regression.
      const sessions = await fetch(`http://127.0.0.1:${PORT}/orchestrator/sessions`, { headers: authHeaders(PORT) })
        .then((r) => r.json())
        .catch(() => []);
      const live = Array.isArray(sessions) ? sessions[0] : null;
      if (!live?.working_dir) {
        check("a live session to read the transcript of", false, "no session listed");
      } else {
        const tr = newestTranscript(live.working_dir);
        let found = false;
        for (let i = 0; i < 30 && !found; i += 1) {
          await new Promise((r) => setTimeout(r, 2000));
          found = tr && existsSync(tr.path) ? readFileSync(tr.path, "utf8").includes(marker) : false;
        }
        check("the message reached claude's own transcript", found, found ? "" : "not in the transcript after 60 s");
      }
    }
  }

  console.log("");
  console.log(
    failures === 0
      ? `PASS — ${skipped} skipped, ${notApplicable} N/A on this OS, 0 failed`
      : `${failures} FAILED — ${skipped} skipped, ${notApplicable} N/A on this OS`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log(`  FAIL  probe crashed — ${e?.stack ?? e}`);
  console.log("1 FAILED");
  process.exit(1);
});
