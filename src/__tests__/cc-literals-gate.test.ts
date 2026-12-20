// T1645 — the GREP GATE. Without it the manifest becomes a fourth stale copy.
//
// A generated manifest only helps if the values stop being typed by hand somewhere else. This scans
// the launcher's own source for literals that belong to Claude Code's enums — hook event names and
// `--effort` levels — outside `src/generated/`, and fails on any site that is not on the allowlist
// below WITH a reason.
//
// House pattern, borrowed from `src-tauri/tests/command_threading.rs`: an explicit allowlist plus a
// DEBT RATCHET, so pre-existing call sites are visible and counted, a NEW one fails immediately,
// and the number can only go down. A gate with no ratchet gets an entry added every time it fires.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CC_EFFORT_LEVELS, CC_HOOK_EVENTS } from "@/generated/cc-capabilities";

// T1770 F18 (worker s846): on Windows `new URL(import.meta.url).pathname` carries a leading slash
// (`/C:/repo/...`), so `resolve` glued it onto the cwd drive and produced a doubled drive letter -
// this file failed to LOAD with ENOENT while the rest of the suite passed. `fileURLToPath` is
// correct on both platforms; nothing else about the gate changes.
const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Sites that legitimately spell one of these values, each with the reason it is not a hand-copy.
 * A site NOT listed here fails the gate. Removing a site from the list (by fixing it) is the only
 * direction this list may move.
 */
const ALLOWED: Array<{ file: string; why: string; ids?: number }> = [
  {
    file: "src/components/stream-view/handle-system-event.ts",
    why:
      "B24: matches the PREFIX of Claude Code's own message text (\"UserPromptSubmit operation blocked " +
      "by hook:\") to recognise a refused prompt - a string CC prints, not a copy of the hook-event list.",
  },
  {
    file: "src/lib/effort-levels.ts",
    why:
      "the per-level COPY: a one-line description (the picker) and a short label (T1873, the " +
      "subagent tray and the statusline). The LIST comes from the manifest via `CC_EFFORT_LEVELS`; what " +
      "is spelled here is material about each level, which a generated file cannot carry. It moved " +
      "out of EffortPicker.tsx in s836 so both consumers read ONE table.",
  },
];

const EXT = /\.(ts|tsx)$/;

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "node_modules" || name === "generated" || name === "__tests__") continue;
      sourceFiles(p, acc);
      continue;
    }
    if (EXT.test(name) && !/\.test\.tsx?$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Hook events are distinctive enough to grep as bare words - but for `Interrupt` (2.1.335), the word
 *  on Mizar's own buttons. */
const HOOK_RE = new RegExp(`\\b(${CC_HOOK_EVENTS.filter((e) => e !== "Interrupt").join("|")})\\b`);

/**
 * Effort levels are ordinary English words — `low` / `high` / `max` appear in severity scales,
 * sizes and CSS. A single one is NOT evidence of a copy, and a gate that fires on
 * `severity: "low" | "mid" | "high"` gets deleted by the next person who trips over it.
 *
 * So the signal is enum SHAPE: three or more DISTINCT levels quoted in the same file. That is what
 * a hand-copied `["low","medium","high","xhigh","max"]` looks like, and it is what caught the
 * third copy of this enum (`EFFORT_LEVELS` in `lib/tauri.ts`) when this gate was first run.
 *
 * Stated limitation: a single invented default (`paneEffort ?? "medium"`) is invisible to it. That
 * one was found by reading, fixed in s829, and is not detectable without false positives.
 */
/**
 * MODEL IDS (T1645 acceptance 4), and why this arm cannot work like the other two.
 *
 * The manifest owns no model list on purpose: `models` is policy `discover` because the s790
 * allow-list dropped `claude-opus-5`, the owner's most-used model, and every surface then reported
 * a model the session was not running. So there is nothing to compare a literal AGAINST — which is
 * exactly why the literals need watching: the next allow-list will be written by hand, in a file
 * nobody thinks of as a registry, and nothing will notice.
 *
 * So this arm matches the SHAPE of a Claude model id rather than a known value: a quoted
 * `[claude-]<family>-<version>` with an optional `[1m]` marker, plus any dated snapshot id. A file
 * that spells one must be on the allowlist, and its DISTINCT-ID COUNT is pinned there — so adding
 * one id to an already-allowed table fails the gate too, which is the form this defect actually
 * takes (a row appended to a table when a new model ships).
 *
 * Stated limitation: the family names below are themselves hand-written. Families change far more
 * slowly than versions, and a gate anchored on them still catches every version-shaped copy; an
 * unknown family arriving with a version number is the one case that slips through.
 */
const MODEL_ID_RE =
  /["'`]((?:claude-)?(?:opus|sonnet|haiku|fable)-\d+(?:-\d+)*(?:\[1m\])?)["'`]|["'`](claude-[a-z]+(?:-\d+)+-\d{8})["'`]/g;

function quotedModelIds(code: string): string[] {
  const found = new Set<string>();
  for (const m of code.matchAll(MODEL_ID_RE)) found.add((m[1] ?? m[2])!);
  return [...found].sort();
}

const EFFORT_ENUM_MIN_DISTINCT = 3;
function quotedEffortLevels(code: string): string[] {
  const found = new Set<string>();
  for (const level of CC_EFFORT_LEVELS) {
    // Quoted (`"high"`, a list or a comparison) OR an object KEY (`high:`, a per-level map — how
    // `EffortPicker` spells its copy, and how a hand-written enum map looks when nobody quotes).
    const quoted = new RegExp(`["'\`]${level}["'\`]`);
    const key = new RegExp(`(^|[{,\\s])${level}\\s*:`, "m");
    if (quoted.test(code) || key.test(code)) found.add(level);
  }
  return [...found];
}

interface Hit {
  file: string;
  kind: "hook event" | "effort level" | "model id";
  sample: string;
  /** Distinct model ids in the file — pinned per allowlist entry so the count can only fall. */
  ids?: number;
}

/** The scan, as a pure function of (path, source) so a test can feed it a planted file. */
export function scanText(rel: string, text: string): Hit[] {
  const hits: Hit[] = [];
  {
    // Comments are prose about the values, not copies of them — a gate that fires on a comment
    // teaches people to delete comments.
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(/\r?\n/)
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    const hook = HOOK_RE.exec(code);
    if (hook) hits.push({ file: rel, kind: "hook event", sample: hook[1]! });
    const levels = quotedEffortLevels(code);
    if (levels.length >= EFFORT_ENUM_MIN_DISTINCT) {
      hits.push({ file: rel, kind: "effort level", sample: levels.sort().join(",") });
    }
    const models = quotedModelIds(code);
    if (models.length > 0) {
      hits.push({ file: rel, kind: "model id", sample: models.join(","), ids: models.length });
    }
  }
  return hits;
}

function scan(): Hit[] {
  const hits: Hit[] = [];
  for (const abs of sourceFiles(join(LAUNCHER, "src"))) {
    const rel = relative(LAUNCHER, abs).split(sep).join("/");
    hits.push(...scanText(rel, readFileSync(abs, "utf8")));
  }
  return hits;
}

describe("Claude Code enum literals outside src/generated", () => {
  const hits = scan();
  const allowedFiles = new Set(ALLOWED.map((a) => a.file));

  it("the scanner actually reads the tree (a scan that matches nothing always passes)", () => {
    expect(sourceFiles(join(LAUNCHER, "src")).length).toBeGreaterThan(50);
  });

  it("every site that spells one is on the allowlist WITH a reason", () => {
    const offenders = hits
      .filter((h) => !allowedFiles.has(h.file))
      .map((h) => `${h.file} — ${h.kind} "${h.sample}"`);
    expect(
      [...new Set(offenders)],
      "these files hand-copy a value the generated manifest owns (src/generated/cc-capabilities.ts: " +
        "CC_EFFORT_LEVELS / CC_HOOK_EVENTS). Import it, or add the file to ALLOWED in this test with " +
        "the reason it is not a copy. This is the gate that keeps the manifest from becoming a " +
        "fourth stale copy (T1645).",
    ).toEqual([]);
  });

  it("the allowlist only shrinks — a stale entry is debt with no owner", () => {
    const stale = ALLOWED.filter((a) => !hits.some((h) => h.file === a.file)).map((a) => a.file);
    expect(
      stale,
      "these allowlist entries no longer contain any such literal — delete them so the list keeps " +
        "meaning what it says",
    ).toEqual([]);
    // T1810 (s848): 5 -> 3. ModelPicker's `MODEL_INFO` / `CURRENT_ALWAYS` and statusline-bridge's
    // `MODEL_LIMITS` / credit tiers are gone: names, windows, default efforts, prices and the
    // current flagships all come from Claude Code's catalog now, so no model id is spelled in src/.
    // B264: 3 -> 2. The tool-approval hook's settings copy (SettingsDialog) went with the hook.
    expect(ALLOWED.length, "the allowlist must not grow past its recorded debt").toBeLessThanOrEqual(2);
  });

  it("an allowed file's model-id count only falls — a new row is a decision, not a formality", () => {
    for (const a of ALLOWED) {
      if (a.ids === undefined) continue;
      const hit = hits.find((h) => h.file === a.file && h.kind === "model id");
      expect(
        hit?.ids ?? 0,
        `${a.file} now spells ${hit?.ids ?? 0} model ids, pinned at ${a.ids}: ${hit?.sample}. ` +
          "Adding a model id by hand is how the s790 allow-list was born. Either derive it, or " +
          "raise the pin IN THE SAME COMMIT and say there why this table must grow.",
      ).toBeLessThanOrEqual(a.ids);
    }
  });

  it("every allowlist entry states its reason", () => {
    for (const a of ALLOWED) expect(a.why.length, `${a.file} needs a reason`).toBeGreaterThan(20);
  });
});

describe("the model-id arm catches a planted literal", () => {
  // A gate is only worth its runtime if it has been seen to FAIL. These feed the scanner the
  // shapes a hand-copied model list actually takes, and the shapes it must NOT fire on.
  const plant = (src: string) => scanText("src/lib/planted.ts", src).filter((h) => h.kind === "model id");

  it("fires on one id in a file that has no business naming one", () => {
    expect(plant(`export const FALLBACK = "claude-opus-5";`)).toHaveLength(1);
  });

  it("fires on a resurrected allow-list", () => {
    const hit = plant(`const MODEL_ALLOWED = ["opus-5", "sonnet-5", "haiku-4-5"];`);
    expect(hit[0]!.ids).toBe(3);
  });

  it("fires on a dated snapshot id of a family it has never heard of", () => {
    expect(plant(`const pinned = "claude-fugue-9-20260401";`)).toHaveLength(1);
  });

  it("does NOT fire on a comment, a version string or an ordinary hyphenated word", () => {
    expect(plant(`// the picker used to hardcode "opus-4-8" here\nconst v = "2.1.278";`)).toEqual([]);
    expect(plant(`const label = "top-5";`)).toEqual([]);
  });
});
