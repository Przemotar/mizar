// T302a Faza 1 — parse `claude --help` output for enum options.
// Avoid hardcoding (the session 107 schema-drift bug -- the `--permission-mode` enum changed).
// Boot: invoke once, cache. Mode dropdowns read from cache.

import { CC_EFFORT_LEVELS } from "@/generated/cc-capabilities";
import { invoke } from "@tauri-apps/api/core";

export interface ClaudeCliOptions {
  permissionModes: string[];
  effortLevels: string[];
  thinkingDisplays: string[];
  models: string[];
  version: string;
}

let cachedOptions: ClaudeCliOptions | null = null;
let inflight: Promise<ClaudeCliOptions> | null = null;

/**
 * Fetch claude CLI options. Cached after first call.
 * Use `force=true` to refresh cache (e.g., after CLI update detection).
 */
export async function fetchClaudeCliOptions(force = false): Promise<ClaudeCliOptions> {
  if (cachedOptions && !force) return cachedOptions;
  if (inflight && !force) return inflight;

  inflight = (async () => {
    try {
      // Version via Rust (resolve_claude_path + --version) — reliable regardless of
      // the GUI process PATH / Tauri shell scope. The frontend Command.create("claude")
      // throws in the packaged GUI (claude not on GUI PATH) → previously "unknown".
      let version = "unknown";
      try {
        const v = (await invoke<string>("claude_version")).trim();
        if (v) version = v;
      } catch (err) {
        console.warn("claude_version (rust) failed:", err);
      }

      // T1414 (s702): help text for enum parsing — from the BACKEND, not the shell plugin.
      //
      // The packaged app does not grant `shell:allow-execute`, so this call ALWAYS failed in the
      // release and silently fell back to a hardcoded list. The dropdowns were frozen at whatever
      // was true when someone last edited the constant — which is how a retired model stayed in the
      // picker and produced "Model not found" three seconds into a session. The Rust side resolves
      // `claude` the same way every spawn does and needs no shell permission.
      let help = "";
      try {
        help = await invoke<string>("claude_help");
      } catch (err) {
        // Still best-effort: a failure just means the bundled fallback lists are used, as before.
        // T1856 row 5: the shell-plugin fallback is gone - the webview has no shell permission.
        console.warn("claude --help (rust) failed, using fallback enums:", err);
      }

      cachedOptions = {
        permissionModes: parseChoices(help, "--permission-mode") ?? FALLBACK_PERMISSION_MODES,
        effortLevels: parseChoices(help, "--effort") ?? FALLBACK_EFFORT_LEVELS,
        thinkingDisplays: parseChoices(help, "--thinking-display") ?? FALLBACK_THINKING_DISPLAYS,
        models: await resolveModels(help),
        version,
      };
      return cachedOptions;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

/** Get cached options without re-fetching. Returns null until first fetch completes. */
export function getCachedOptions(): ClaudeCliOptions | null {
  return cachedOptions;
}

/**
 * T1414 (s702) — the model list, from the only sources that actually know.
 *
 * `claude --help` does NOT enumerate models: it says "provide an alias for the latest model (e.g.
 * 'fable', 'opus', or 'sonnet') or a model's full name". So the picker had no live source and shipped
 * a constant, which had already drifted — it offered `sonnet-4-6` (never once used on this machine)
 * and omitted `opus-4-6` (used). Choosing a retired id costs a session that dies three seconds in
 * with "Model not found".
 *
 * Two honest sources, in order:
 *   1. the ALIASES the CLI itself names in that sentence — always valid by construction, because an
 *      alias resolves to whatever the latest model IS;
 *   2. the models this machine has actually RUN (~/.claude.json → lastModelUsage): a model is there
 *      because a real call succeeded with it. Not "advertised" — "worked, here, recently".
 *
 * If both come up empty the caller keeps its bundled fallback, exactly as before.
 */
export function parseModelAliases(help: string): string[] {
  const m = help.match(/--model[\s\S]{0,300}?e\.g\.\s*([^)]+)\)/i);
  if (!m) return [];
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1].trim()).filter(Boolean);
}

async function resolveModels(help: string): Promise<string[]> {
  // A future CLI may start enumerating them; if it does, that wins.
  const enumerated = parseChoices(help, "--model");
  if (enumerated && enumerated.length > 0) return enumerated;

  let used: string[] = [];
  try {
    used = await invoke<string[]>("known_models");
  } catch (err) {
    console.warn("known_models (rust) failed:", err);
  }
  // s811 (user decision): EXPLICIT models only -- aliases dropped from the default list ("better to
  // pick the model explicitly"; with aliases + concrete ids the picker was too long and every
  // family appeared twice). Aliases remain ONLY as the last resort on a machine with no CC
  // history, where they are the one set of names guaranteed to work.
  if (used.length > 0) return used;
  return parseModelAliases(help);
}

/**
 * Parse choices from claude --help output.
 * Pattern: `--flag <value>  description [acceptEdits, auto, …]`, or a `(choices: …)` block that may
 * wrap across lines. Exported for unit testing (session 234) — this parser exists specifically to
 * survive CLI schema drift (session 107 `--permission-mode` enum change), so its behavior is pinned.
 */
export function parseChoices(help: string, flag: string): string[] | null {
  // Try pattern 1: bracketed list on same line as flag.
  const bracketRe = new RegExp(`${escapeRe(flag)}[^\\[\\n]*\\[([^\\]]+)\\]`, "i");
  const m1 = help.match(bracketRe);
  if (m1) {
    const items = m1[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length > 0) return items;
  }

  // Try pattern 2: "(choices: …)" — QUOTED and WRAPPED ACROSS LINES in the current CLI:
  //
  //   --permission-mode <mode>   Permission mode to use for the session
  //                              (choices: "acceptEdits", "auto",
  //                               "bypassPermissions", "manual",
  //                               "dontAsk", "plan")
  //
  // s702: the old character class was [\w\-, |]+ — no quotes, no newlines — so the match stopped
  // dead at the first `"` and the parse returned nothing. The launcher then fell back to its
  // hardcoded list, which had already drifted: it offered "default" (the CLI dropped it) and hid
  // "manual" (the CLI added it). A parser that silently returns null is indistinguishable from "the
  // CLI has no choices here" — which is exactly why the drift went unnoticed.
  const clean = (raw: string) =>
    raw
      .split(/[,|]/)
      .map((s) => s.trim().replace(/^["']|["']$/g, "").trim())
      .filter(Boolean);

  // 2a — the parenthesised form the CLI uses today; the list may wrap across lines, so read to the
  // closing paren rather than to the end of the line.
  const paren = help.match(new RegExp(`${escapeRe(flag)}[\\s\\S]{0,300}?\\(choices?:?\\s*([^)]+)\\)`, "i"));
  if (paren) {
    const items = clean(paren[1]);
    if (items.length > 0) return items;
  }

  // 2b — the bare form ("choices: a, b, c" with no parentheses), kept because it is what earlier CLI
  // versions printed and the parser's job is to survive drift in BOTH directions.
  const bare = help.match(new RegExp(`${escapeRe(flag)}[\\s\\S]{0,300}?choices?:?\\s*([^\\n)]+)`, "i"));
  if (bare) {
    const items = clean(bare[1]);
    if (items.length > 0) return items;
  }

  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Fallback enums per claude CLI v2.1.126 (session 107 confirmed).
// Used when parsing fails (offline, CLI not installed, schema drift).
const FALLBACK_PERMISSION_MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "default",
  "dontAsk",
  "plan",
];

// s792 — "auto" REMOVED. It is not a value `--effort` accepts on CC 2.1.220; the binary's own
// list is low|medium|high|xhigh|max (8 occurrences). The invented entry reached the picker, the
// user could select it, and `EFFORT_ALLOWED` then silently dropped it on the way to argv — so the
// UI offered a level that could never take effect. An offered option that cannot be applied is the
// same lying-affordance class as a button with no command behind it.
// s829 (T1645) — the fallback no longer SPELLS the enum: it comes from the generated manifest,
// extracted from the installed binary and drift-gated. This file used to be one of three
// hand-written copies (with `EFFORT_LEVELS` in tauri.ts and `EFFORT_ALLOWED` in model.rs), which
// is how an invented `auto` survived in one of them for 94 releases.
const FALLBACK_EFFORT_LEVELS: string[] = [...CC_EFFORT_LEVELS];

const FALLBACK_THINKING_DISPLAYS = ["summarized", "omitted"];
