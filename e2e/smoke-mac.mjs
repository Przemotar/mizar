#!/usr/bin/env node
// smoke-mac.mjs — launcher live smoke for macOS (s703).
//
// Why a separate file: the full e2e/smoke.mjs drives the page over CDP — Tauri's webview on
// macOS is WKWebView, which does NOT speak CDP. That used to make DOM-level assertions
// unavailable here; since T1751 (s832) they run over the app's OWN driver channel (`/ui/*`,
// armed with --audit-driver) instead, which needs no CDP and no OS input — see step 6 and
// `e2e/ui-driver-client.mjs`. What this probe asserts on Mac:
//   1. the app runs and its hook/orchestrator backend answers on 127.0.0.1:1436;
//   2. the T1411 live-session guard REFUSES a spawn into an occupied checkout;
//   3. (opt-in --with-spawn <agent>) a real spawn goes through spawn_session_pty — PTY, never
//      `-p` (FENCE ①) — with the CC-nesting env scrub receipt and a tailed transcript path,
//      all read from the launcher's own log (the same oracle the Windows smoke uses).
//   4. DOM-level checks through the driver channel: the transcript scrolls, the composer takes
//      text, the window resizes, a screenshot lands — all without touching the cursor.
//
// Usage: node e2e/smoke-mac.mjs [--port 1436] [--app-id <id> [--product <name>]] [--with-spawn <agent_id>] [--no-spawn]
// Exit 0 = all executed assertions held (CDP ones are SKIP-by-design, printed honestly).
//      1 = an executed assertion failed.
//      2 = wrong platform (this is the macOS variant).
//      3 = NOTHING was asserted: every step was skipped for an unmet precondition. Not a pass
//          — there is no evidence — and not a code defect either. Same meaning as run-all.mjs
//          exit 3 (D2, s829).
//
// D4 (s829) — `--no-spawn`. Step 3 posts to /orchestrator/spawn UNCONDITIONALLY, and when the
// target checkout happens to be free that really starts a `claude` session. So the only macOS gate
// was unrunnable while the owner sat near a usage limit, which is exactly when a cheap gate is
// worth most. `--no-spawn` skips the steps that can spawn and reports them as SKIPPED WITH A
// REASON — never as a pass: a guard that was not exercised has not held. Everything that costs
// nothing (the backend probe, the log-derived money assertions) still runs.

import { readFileSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import os from "node:os";
import { UiDriver, lightsVerdict } from "./ui-driver-client.mjs";
import { pidOnPort, windowIdForPid } from "./qa-driver.mjs";
import { appConfigDir, appIdentifier, authHeaders } from "./control-token.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const has = (n) => process.argv.includes(`--${n}`);
const PORT = Number(arg("port", 1436));
const NO_SPAWN = has("no-spawn");
const SPAWN_AGENT = arg("with-spawn", null);
// `--app-id` / `--product` point the probe at a twin built with its own identifier (the audit
// copy, CONTRIBUTING § Auditing a second instance): its log and its token live under that id, and
// reading the main copy's log instead passed the spawn checks on someone else's evidence.
const APP_ID = arg("app-id", appIdentifier());
const PRODUCT = arg("product", APP_ID === appIdentifier() ? "Mizar" : "Mizar Audit");
const LOG = join(os.homedir(), "Library", "Logs", APP_ID, `${PRODUCT}.log`);
if (APP_ID !== appIdentifier() && !process.env.LC_CONTROL_TOKEN) {
  const t = join(appConfigDir(APP_ID), `control-token-${PORT}`);
  if (existsSync(t)) process.env.LC_CONTROL_TOKEN = readFileSync(t, "utf8").trim();
}

let failed = 0;
let executed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  executed++;
  if (!ok) failed++;
};
const skip = (name, why) => console.log(`  SKIP  ${name} — ${why}`);

/**
 * s829 — kill the `claude` child of one session and confirm it is gone.
 *
 * The launcher exposes no close route on the hook API (`health` / `sessions` / `spawn` / `write`),
 * so a probe that spawns must clean up at the process level. Matching on the session UUID is exact:
 * the argv of a launcher-spawned session carries `--session-id <uuid>`.
 */
// FIRST VERSION OF THIS FUNCTION LIED, and it is worth writing down because it is the exact class
// this file exists to catch. It ran `pkill -f "--session-id <uuid>"` and then
// `pgrep -f "--session-id <uuid>"`, treating "pgrep threw" as "the process is gone". Both commands
// parse a pattern starting with `--` as their OWN option and fail — so BOTH instruments errored,
// and the second error was read as success. Measured: the smoke printed
// "PASS … killed claude --session-id ca68d1d2…" while `pgrep` showed pid 91942 still running.
//
// So: match the UUID alone (unique, no leading dash), and distinguish pgrep's exit codes —
// 0 = matches, 1 = no match, anything else = the instrument itself failed and must not be read as
// an answer.
function pidsFor(sessionId) {
  try {
    const out = execFileSync("pgrep", ["-f", sessionId], { encoding: "utf8" });
    return { state: "alive", pids: out.split(/\s+/).filter(Boolean) };
  } catch (err) {
    if (err?.status === 1) return { state: "absent", pids: [] };
    return { state: "unknown", pids: [], why: `pgrep exit ${err?.status}` };
  }
}

/** Kill the `claude` child of one session. Returns "killed" | "absent" | "alive" | "unknown". */
function killSession(sessionId) {
  if (!/^[0-9a-f][0-9a-f-]{15,39}$/i.test(sessionId)) return "unknown"; // never pass free text to kill
  const before = pidsFor(sessionId);
  if (before.state !== "alive") return before.state;
  for (const sig of ["-TERM", "-KILL"]) {
    for (const pid of pidsFor(sessionId).pids) {
      try {
        execFileSync("kill", [sig, pid], { stdio: "ignore" });
      } catch {
        /* already gone between the two calls — the re-check below is the verdict */
      }
    }
    // Give the child a moment to die before asking again (TERM is not instantaneous).
    try {
      execFileSync("sleep", ["1"], { stdio: "ignore" });
    } catch {
      /* sleep is not load-bearing */
    }
    const after = pidsFor(sessionId);
    if (after.state === "absent") return "killed";
    if (after.state === "unknown") return "unknown";
  }
  return "alive";
}

const get = async (path) => {
  // s839: /orchestrator/sessions and the mutating verbs need the launcher's per-launch token.
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: authHeaders(PORT) }).catch(() => null);
  return r && r.ok ? r.json() : null;
};

async function main() {
  if (process.platform !== "darwin") {
    console.error("smoke-mac.mjs is the macOS variant — on Windows run e2e/smoke.mjs (CDP).");
    process.exit(2);
  }

  // 1. backend alive (the 1436 bind doubles as the "launcher running" probe)
  //
  // D2 (s829) — AN UNMET PRECONDITION IS NOT A FAILURE. "The app is not running" used to be
  // ranked FAIL here, while the runner that owns this probe calls the same condition a SKIP
  // printed with its precondition (`e2e/run-all.mjs` PROBES[smoke-mac].needs, and
  // `e2e/CONTRIBUTING.md § What the runner refuses to do`). Two vocabularies for one state meant
  // anything calling this file directly — CI, a future harness, a person — read red where the
  // project's own semantics say "no evidence". The probe now speaks the runner's vocabulary:
  // backend absent → SKIP with the command that fixes it, and the run ends with NOTHING asserted,
  // which `finish()` still refuses to call a pass.
  const sessions = await get("/orchestrator/sessions");
  if (!Array.isArray(sessions)) {
    skip(
      "backend answers /orchestrator/sessions",
      "the launcher is not running on 127.0.0.1:" +
        PORT +
        " — start it first: src-tauri/target/{debug,release}/claude-launcher. Every later step " +
        "reads that backend or its log, so none of them can run either",
    );
    return finish();
  }
  check("backend answers /orchestrator/sessions", true, `${sessions.length} session(s) listed`);

  // 2. log file exists at the Mac path (tauri-plugin-log default)
  check(`log file at ~/Library/Logs/${APP_ID}/${PRODUCT}.log`, existsSync(LOG));

  // 3. T1411 guard: spawning into THIS repo's occupied checkout must be REFUSED
  //    (this test itself runs inside a live session, so its checkout is occupied by definition
  //    only when run from a CC session; otherwise the spawn may succeed — detect and report).
  const r = NO_SPAWN
    ? null
    : await fetch(`http://127.0.0.1:${PORT}/orchestrator/spawn`, {
        method: "POST",
        headers: authHeaders(PORT, { "Content-Type": "application/json" }),
        body: JSON.stringify({ agent_id: arg("agent", "alpha"), label: "smoke-mac-guard-probe" }),
      }).catch(() => null);
  const body = r ? await r.text() : "";
  if (NO_SPAWN) {
    // NOT a pass. The guard is unproven by this run, and the line has to say so, because the
    // reason anyone reaches for --no-spawn (a usage freeze) is also when it is most tempting to
    // read a quiet run as a green one.
    skip(
      "T1411 live-session guard refuses occupied checkout",
      "--no-spawn: the probe POSTs /orchestrator/spawn and starts a real `claude` when the " +
        "checkout is free. The guard is UNPROVEN by this run — rerun without --no-spawn to gate it",
    );
  } else if (body.includes("OCCUPIED")) {
    check("T1411 live-session guard refuses occupied checkout", true);
  } else if (r && r.ok) {
    // s829 — THE PROBE HAS A SIDE EFFECT, and it used to be left for a human to notice. Measured
    // this run: with the checkout free it really spawned
    // `claude --session-id <uuid> --dangerously-skip-permissions --model opus` into the owner's
    // MAIN alpha checkout, the hook API has no close route, and the GUI is unreachable on macOS —
    // so the only way out was killing the PID by hand. A smoke that mutates the operator's
    // environment and prints "close it in the app" is not a gate anyone runs twice.
    let spawned = null;
    try {
      spawned = JSON.parse(body);
    } catch {
      /* not JSON — reported below */
    }
    if (spawned?.session_id) {
      const verdict = killSession(spawned.session_id);
      const short = spawned.session_id.slice(0, 8);
      const detail = {
        killed: `killed the claude child of ${short}… (its detached window stays; close it when convenient)`,
        absent: `no claude child for ${short}… was running by the time we looked`,
        alive: `STILL RUNNING — kill it by hand: pkill -f "${spawned.session_id}"`,
        unknown: `could not determine — check by hand: pgrep -f "${spawned.session_id}"`,
      }[verdict];
      check(
        "T1411 guard probe cleans up the session it created",
        verdict === "killed" || verdict === "absent",
        detail,
      );
    } else {
      check("T1411 guard probe returned a session id to clean up", false, body.slice(0, 120));
    }
    skip("T1411 guard verdict", "checkout was free — the spawn succeeded, so the guard was not exercised");
  } else {
    check("T1411 guard probe reachable", false, body.slice(0, 120));
  }

  // 4. money assertion from the log: every spawn goes through spawn_session_pty, never `-p`
  if (existsSync(LOG)) {
    const log = readFileSync(LOG, "utf-8");
    const spawns = log.match(/spawn_session_pty:/g) || [];
    if (spawns.length > 0) {
      check("spawn path is spawn_session_pty (PTY)", true, `${spawns.length} spawn log-lines`);
      check("no `-p`/--print in any spawn line (FENCE ①)", !/spawn[^\n]*(--print|\s-p\s)/.test(log));
      check("CC-nesting env scrub receipt present (T1415)", log.includes("CC-nesting env scrubbed"));
    } else {
      skip("PTY/env-scrub log assertions", "no spawn in this log yet — rerun with --with-spawn <agent>");
    }
  }

  // 5. optional REAL spawn (costs a session boot — opt-in only)
  if (SPAWN_AGENT && NO_SPAWN) {
    skip(`--with-spawn ${SPAWN_AGENT}`, "--no-spawn was also passed; the two contradict, and the cheaper one wins");
  } else if (SPAWN_AGENT) {
    const sr = await fetch(`http://127.0.0.1:${PORT}/orchestrator/spawn`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: SPAWN_AGENT, label: "smoke-mac-spawn" }),
    }).catch(() => null);
    const sb = sr ? await sr.json().catch(() => null) : null;
    check(`--with-spawn ${SPAWN_AGENT} returns session_id`, !!(sb && sb.session_id), JSON.stringify(sb).slice(0, 120));
    if (sb && sb.session_id) {
      await new Promise((res) => setTimeout(res, 6000));
      const after = await get("/orchestrator/sessions");
      check("spawned session listed active", Array.isArray(after) && after.some((s) => s.session_id === sb.session_id));
      // s829: --with-spawn is an OPT-IN real spawn, so it is left running on purpose — but say
      // exactly how to end it, since the app offers no close route a script can call.
      console.log(
        "  NOTE  spawned session left running ON PURPOSE (--with-spawn). End it in the app, or: " +
          `pkill -f "--session-id ${sb.session_id}"`,
      );
    }
  }

  // 6. DOM-level assertions over the app's own driver channel (T1751).
  //
  // This is the step that made the macOS gate blind for a year: WKWebView speaks no CDP, so
  // "drive the page" meant synthetic OS mouse/keyboard — which takes the owner's machine for the
  // length of the run. The channel dispatches the same events INSIDE the webview instead, so the
  // assertion below is paired with a cursor-did-not-move check: if the numbers differ, the run
  // used OS input somewhere and the whole point was lost.
  await driveDom();

  finish();
}

/** The cursor position, read through Quartz. `null` when pyobjc is not importable here. */
function mousePosition() {
  try {
    const out = execFileSync(
      "python3",
      ["-c", "import Quartz;p=Quartz.CGEventGetLocation(Quartz.CGEventCreate(None));print(f'{p.x:.1f},{p.y:.1f}')"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out.trim();
  } catch {
    return null;
  }
}

/**
 * The launcher's CGWindowID, so `screencapture -l` can photograph the WINDOW. B341 review S4: by the
 * pid listening on this probe's port (qa-driver's pidOnPort + windowIdForPid), never by an owner
 * name - "Mizar" also matches the owner's installed copy next to an audit twin. `null` when it
 * cannot be resolved: the shots are then the web view's own snapshot (the app refuses a screen
 * region, and refuses a window id that is not its own).
 */
function launcherWindowId() {
  const pid = pidOnPort(PORT);
  return pid ? windowIdForPid(pid) : null;
}

/**
 * How many distinct colours are in a grid of samples? A window that was captured while the app sat
 * in the background (or while the display slept) comes back as ONE flat colour, and the file size
 * gives nothing away - a 2880x1800 blank PNG is ~99 KB. MEASURED in this session: the first
 * "screenshot written PASS" of this probe was a solid white 2880x1800 image, which is exactly the
 * kind of evidence that is worse than none.
 *
 * Returns the sample count, or null when pyobjc is not importable (then the shot is reported as
 * UNVERIFIED rather than as a pass).
 */
function distinctColours(path) {
  const py = [
    "import sys,Quartz",
    "src=Quartz.CGImageSourceCreateWithURL(Quartz.CFURLCreateFromFileSystemRepresentation(None,sys.argv[1].encode(),len(sys.argv[1].encode()),False),None)",
    "img=Quartz.CGImageSourceCreateImageAtIndex(src,0,None)",
    "w=Quartz.CGImageGetWidth(img); h=Quartz.CGImageGetHeight(img)",
    "prov=Quartz.CGDataProviderCopyData(Quartz.CGImageGetDataProvider(img))",
    "buf=bytes(prov); bpr=Quartz.CGImageGetBytesPerRow(img); bpp=Quartz.CGImageGetBitsPerPixel(img)//8",
    "seen=set()",
    "ys=[h*i//20 for i in range(20)]; xs=[w*i//20 for i in range(20)]",
    "[seen.add(buf[y*bpr+x*bpp:y*bpr+x*bpp+3]) for y in ys for x in xs]",
    "print(len(seen))",
  ].join(";");
  try {
    const out = execFileSync("python3", ["-c", py, path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return Number(out.trim());
  } catch {
    return null;
  }
}

async function driveDom() {
  const ui = new UiDriver(PORT);
  const health = await ui.health();
  if (!health.armed) {
    skip(
      "DOM assertions through the UI driver channel",
      `${health.reason}. Arm it: LC_AUDIT_DRIVER=1 open -a "Mizar" (or pass --audit-driver)`,
    );
    return;
  }
  const mouseBefore = mousePosition();

  // The transcript container is the element every scroll defect lives in. It only exists when a
  // pane is open, and "no pane is open" is an unmet PRECONDITION (the runner's vocabulary), not a
  // defect - the first live run of this step called it a FAIL on a freshly started app.
  const transcript = await ui.query("[data-testid='transcript']");
  if (!transcript.ok) {
    const panes = await ui.query("[data-testid='project-row']");
    skip(
      "transcript assertions (scroll, horizontal overflow)",
      panes.ok
        ? "no session pane is open in the launcher - open one (or resume a session) and rerun; " +
          "this probe will not spawn one, because that costs a model session"
        : `neither a pane nor the project sidebar answered (${transcript.error}) - is the window rendered?`,
    );
  } else {
    check(
      "transcript container is on screen",
      transcript.visible === true,
      `${Math.round(transcript.rect.w)}x${Math.round(transcript.rect.h)}`,
    );
  }

  if (transcript.ok) {
    const down = await ui.scroll("[data-testid='transcript']", 400);
    if (!down.ok) {
      check("transcript scrolls on a driver wheel event", false, down.error);
    } else if (down.scrollHeight <= down.clientHeight) {
      skip("transcript scrolls on a driver wheel event", "the loaded transcript is shorter than the pane — nothing to scroll");
    } else {
      check("transcript scrolls on a driver wheel event", down.scrollTop > 0, `scrollTop=${down.scrollTop}`);
      const up = await ui.scroll("[data-testid='transcript']", -400);
      check("and scrolls back up", up.ok && up.scrollTop < down.scrollTop, `scrollTop=${up.scrollTop}`);
    }

    // T1751 item 8: a pane must never scroll horizontally. This is the live half of the unit test
    // — jsdom has no layout, so only the real window can answer it.
    const geom = await ui.query("[data-testid='transcript']");
    check(
      "no horizontal overflow in the transcript (scrollWidth <= clientWidth)",
      geom.ok && geom.scrollWidth <= geom.clientWidth + 1,
      geom.ok ? `scrollWidth=${geom.scrollWidth} clientWidth=${geom.clientWidth}` : geom.error,
    );
  }

  // The composer: typed through the channel, then cleared. Nothing is SENT — no Enter is pressed,
  // so this cannot cost a model turn.
  const typed = await ui.type("[data-testid='composer']", "T1751 driver-channel probe");
  if (typed.ok) {
    check("composer accepts driver-typed text", typed.value === "T1751 driver-channel probe", typed.value);
    const cleared = await ui.type("[data-testid='composer']", "");
    check("composer left empty after the probe", cleared.ok && cleared.value === "", cleared.value ?? cleared.error);
  } else {
    skip("composer accepts driver-typed text", `${typed.error} — no pane open?`);
  }

  // click + key, end to end, on a control that spends nothing. Every other clickable thing in the
  // sidebar starts a real session, and a gate does not get to do that by itself.
  // B306: by aria-label - the title carries the platform's shortcut and was renamed once already.
  // Works from either sidebar state (his launcher may well be sitting collapsed), and restores the
  // state it found. The rows are the observable effect: present with the sidebar open, absent with
  // it closed.
  const startedOpen = (await ui.query("[data-testid='project-row']")).ok;
  const toggleTitle = startedOpen ? "Hide sidebar" : "Show sidebar";
  const toggled = await ui.click(`[aria-label='${toggleTitle}']`);
  if (!toggled.ok) {
    check("click through the channel toggles the sidebar", false, `${toggleTitle}: ${toggled.error}`);
  } else {
    const after = (await ui.query("[data-testid='project-row']")).ok;
    check(
      "click through the channel toggles the sidebar",
      after === !startedOpen,
      `project rows ${startedOpen ? "open" : "closed"} -> ${after ? "open" : "closed"}`,
    );
    // Ctrl+B is the app's own shortcut: the `key` verb reaching a document-level listener, and the
    // move that puts the sidebar back where it was.
    await ui.key("b", ["ctrl"]);
    const restored = (await ui.query("[data-testid='project-row']")).ok;
    check(
      "Ctrl+B through the channel toggles it back",
      restored === startedOpen,
      `project rows ${after ? "open" : "closed"} -> ${restored ? "open" : "closed"}`,
    );
    if (restored !== startedOpen) {
      // Never leave his launcher in a state the probe caused.
      await ui.click(`[aria-label='${startedOpen ? "Show sidebar" : "Hide sidebar"}']`);
    }
  }

  // A selector nobody will ever add: the probe's own positive plant. If this "passes", the channel
  // is answering without looking, and every check above is worthless.
  const ghost = await ui.query("[data-testid='no-such-element-t1751']");
  check(
    "the channel reports NOT_FOUND for an element that does not exist (instrument check)",
    ghost.ok === false && String(ghost.error).startsWith("NOT_FOUND:"),
    String(ghost.error),
  );

  // Resize to the narrow width the layout rules name (720), photograph it, restore. `resize` is
  // the one verb the Rust half owns: a webview cannot resize its own OS window.
  /**
   * MEASURED on this machine (s832) and worth writing down, because the first diagnosis was WRONG:
   * `screencapture` answered "could not create image from window" for both the window and the rect
   * path, which reads like a Screen Recording permission problem. It was not - the DISPLAY WAS
   * ASLEEP (a full-screen capture came back solid black, and one `caffeinate -u` later the same
   * window captured fine). So the probe wakes the display first, and if capture still fails it
   * names both candidate causes instead of picking one.
   *
   * Either way this is an unmet precondition in this file's vocabulary: printed with its fix, never
   * counted as a pass, never counted as a defect in the code.
   */
  /** A written file is not a photograph: a blank frame must not pass. */
  const judgeShot = (name, out, bytes, how) => {
    const colours = distinctColours(out);
    if (colours === null) {
      return skip(
        `${name} [unverified]`,
        `${out} ${bytes}B via ${how} - written, but pyobjc is not importable here so nothing ` +
          "checked whether it is blank; install pyobjc-framework-Quartz or pass PYTHONPATH",
      );
    }
    if (colours <= 2) {
      return skip(
        name,
        `${out} came back as a FLAT ${colours}-colour image via ${how}: the window was captured ` +
          "while the app was in the background or the display was asleep, so WKWebView had drawn " +
          "nothing. Bring the launcher to the front (or run this while you are at the machine) " +
          "and rerun - a blank PNG is not evidence",
      );
    }
    return check(name, true, `${out} ${bytes}B via ${how}, ${colours} distinct colours sampled`);
  };

  const shotResult = (name, r, out, winId) => {
    if (r.ok) return judgeShot(name, r.out, r.bytes, r.captured);
    const denied = /could not create image|not authoriz|screen record/i.test(String(r.error ?? ""));
    if (denied && winId !== null) {
      // ISOLATED, s832: with the display awake, THIS process captures window <id> happily while the
      // launcher process gets "could not create image from window" for the same id. So it is a
      // per-process Screen Recording grant, and the probe has it. Falling back keeps the evidence
      // coming, and the line says WHO took the shot - a capture attributed to the wrong process is
      // how a permission problem stays invisible for a year.
      try {
        execFileSync("screencapture", ["-x", "-o", "-l", String(winId), out], { stdio: "ignore" });
        const bytes = statSync(out).size;
        if (bytes === 0) return check(name, false, `${out} is empty`);
        return judgeShot(name, out, bytes, "the PROBE (the app is not granted Screen Recording)");
      } catch (err) {
        return skip(name, `neither the app nor this probe could capture window ${winId}: ${err?.message ?? err}`);
      }
    }
    if (denied) {
      return skip(
        name,
        `the OS would not hand over the pixels: ${r.error}. Two causes: the display is asleep or ` +
          "locked (wake it - `caffeinate -u -t 10`), or the process holds no Screen Recording " +
          "permission (System Settings > Privacy & Security > Screen Recording)",
      );
    }
    return check(name, false, String(r.error));
  };

  // A capture of a sleeping display is solid black, and a black PNG is worse than no PNG: it looks
  // like evidence. One short wake, no input, nothing focused.
  try {
    execFileSync("caffeinate", ["-u", "-t", "15"], { stdio: "ignore", timeout: 2000 });
    // MEASURED: the wake is not instant - a capture fired immediately after still came back
    // "could not create image". Two seconds was enough on this machine.
    await new Promise((res) => setTimeout(res, 2500));
  } catch {
    /* `caffeinate` is a convenience, not a precondition - the shot below reports what it got */
  }

  const winId = launcherWindowId();
  const shotDir = arg("shots", os.tmpdir());
  // s837 point 17 (owner, 08:05): a capture from a binary without Screen Recording consent raises
  // macOS's own dialog over whatever he is doing, and the permission then applies only to a fresh
  // process — so a probe that photographs by default can cost him the session he is working in.
  // Shots are opt-in, and even then only when the app says the permission is there.
  const shotHealth = await ui.health().catch(() => ({}));
  if (!has("shots")) {
    skip("window resize + screenshot through the channel", "no --shots (screenshots are opt-in)");
  } else if (shotHealth.screen_recording === "denied") {
    skip(
      "window resize + screenshot through the channel",
      "this binary holds no Screen Recording permission — grant it first (CONTRIBUTING.md § Screen Recording consent); nothing here will ask for it",
    );
  } else {
  // B341: by window id, or the web view's own snapshot - the app refuses a screen-region shot.
  const shoot = (out) => (winId !== null ? ui.screenshot(out, winId) : ui.snapshot(out));
  const before = await ui.resize(1440, 900);
  if (!before.ok) {
    skip("window resize + screenshot through the channel", before.error);
  } else {
    const narrow = await ui.resize(720, 900);
    check("window resizes to 720 through the channel", narrow.ok, JSON.stringify(narrow.outer_logical ?? narrow.error));
    const narrowOut = `${shotDir}/t1751-narrow-720.png`;
    shotResult("screenshot at 720 written", await shoot(narrowOut), narrowOut, winId);
    const wide = await ui.resize(1440, 900);
    check("window restored to 1440", wide.ok, JSON.stringify(wide.outer_logical ?? wide.error));
    const wideOut = `${shotDir}/t1751-wide-1440.png`;
    shotResult("screenshot at 1440 written", await shoot(wideOut), wideOut, winId);
    if (winId === null) {
      console.log(
        "  NOTE  no CGWindowID resolved for the pid on this port, so the shots above are the web view's " +
          "own snapshot (page only, no title bar) - never a screen region (B341)",
      );
    }
  }
  }

  // B349 (a): the native traffic lights on the header line (B154 / B165 / B326), measured off the
  // NSWindow - no Screen Recording needed. After a resize the app re-applies once the resizes have
  // been quiet for 400 ms (traffic_lights.rs SETTLE_MS), so wait past that first.
  await new Promise((res) => setTimeout(res, 700));
  const lights = lightsVerdict(await ui.trafficLights());
  if (lights.state === "skip") skip("traffic lights on the header line", lights.detail);
  else check("traffic lights on the header line", lights.state === "pass", lights.detail);

  const mouseAfter = mousePosition();
  if (mouseBefore === null || mouseAfter === null) {
    skip(
      "the cursor did not move (the whole point of the channel)",
      "pyobjc is not importable by this python3 — install pyobjc-framework-Quartz or pass PYTHONPATH",
    );
  } else {
    check("the cursor did not move (the whole point of the channel)", mouseBefore === mouseAfter, `${mouseBefore} -> ${mouseAfter}`);
  }
}

function finish() {
  // A run that asserted NOTHING is not a green run — it is a runner that did not run. Without this
  // line, `--no-spawn` on a machine where the app is not even started would print only SKIPs and
  // exit 0, which is the exact shape of a gate that silently stops gating.
  if (executed === 0) {
    // Worker R's rule, kept verbatim in force: a run that asserted nothing must never exit 0.
    // D2 only changes WHICH non-zero code it is — 3 ("nothing ran, no evidence") instead of 2,
    // so an unmet precondition stops being indistinguishable from a real failure.
    console.log(
      "NOTHING WAS ASSERTED — every step was skipped for an unmet precondition (see above); " +
        "this is not a pass, and not a defect either: there is simply no evidence",
    );
    process.exit(3);
  }
  console.log(
    failed === 0
      ? `ALL EXECUTED ASSERTIONS PASS (${executed} executed${NO_SPAWN ? "; --no-spawn: the T1411 guard was NOT exercised" : ""})`
      : `${failed} FAILED (of ${executed} executed)`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main();
