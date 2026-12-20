#!/usr/bin/env node
/**
 * cc-slash-commands.mjs - Claude Code's own `/` list for one version, from the cc-update probe's
 * capture of the TUI menu (B270, B278 P3).
 *
 * The launcher's `/` popover used to be a hand-kept table of built-in commands plus a scan of skill
 * folders on disk, so Claude Code's BUNDLED skills (`/code-review`, `/simplify`, `/schedule`, ...)
 * never showed: they live in neither. The menu Claude Code draws is the one complete source (the
 * binary spells only some names as literals, see cc-capabilities.mjs; `claude -p` is not used - the
 * owner's rule). The probe walks that menu (`drive.mjs ... menu:slash-menu`); this script keeps
 * Claude Code's OWN rows of the capture and drops the capturing user's:
 *
 *   - a `<plugin>:<name>` row is a plugin's;
 *   - a row whose name is not a string in the version's binary is not Claude Code's (B851: from
 *     2.1.339 the binary is compiled and quotes no names: a row of the newest older list is Claude
 *     Code's, and so is a new one the binary names that no folder on the disk has);
 *   - a row named like a skill or command found on disk (`~/.claude/skills` at any depth - synced
 *     account skills sit in subfolders -, `~/.claude/commands`, every installed plugin's folders)
 *     is the user's when the binary does not name it or the menu shows the disk file's description;
 *   - a capture that already marks rows (`source` other than `claude-code`) is honoured too.
 *
 * Account-dependent text is cut so a capture on another machine gives the same file: the free-run
 * counter (`3 free left · `) and the current model (`(currently Haiku 5.5)`). Rows are sorted by
 * name (the menu's own order follows the user's recent use).
 *
 * Usage:
 *   node scripts/cc-slash-commands.mjs <capture.json> [--bin <claude binary of that version>]
 *
 * Writes `src/generated/cc-slash-commands.<version>.json` and rewrites the Rust pointer
 * `src-tauri/src/cc_slash_lists.rs` (`include_str!` of every version's file; `slash.rs` picks the
 * installed version's list, or the nearest older one).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
const OUT_DIR = process.env.CC_SLASH_DIR || join(LAUNCHER, "src", "generated");
const RUST_POINTER = process.env.CC_SLASH_RUST || join(LAUNCHER, "src-tauri", "src", "cc_slash_lists.rs");
const FILE_RE = /^cc-slash-commands\.(\d+\.\d+\.\d+)\.json$/;

/**
 * Rows whose description carries the capturing account's plan or entitlement (B270 review): the row
 * stays - Claude Code answers an unavailable one itself - with a plan-neutral text, so a capture on
 * another account gives the same file. A new such row found while reading a regenerated file's
 * diff is added here (SKILL.md, step 6).
 */
export const ACCOUNT_NEUTRAL = {
  upgrade: "Upgrade your plan for higher rate limits",
  // B353: its menu row shows the capturing machine's sandbox state (`◯ sandbox disabled (⏎ to configure)`).
  sandbox: "Configure the Bash sandbox",
};

/** Cut what depends on the capturing account, keep the rest exactly as Claude Code wrote it. */
export function normalizeDescription(d) {
  return d
    .replace(/^\d+ free[^·]*·\s*/, "")
    .replace(/\s*\(currently [^)]*\)/, "")
    .replace(/\s+/g, " ")
    .trim();
}

const squash = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Claude Code's own rows of a menu capture. Pure: `hasString(name)` says whether the binary holds
 * `"<name>"`, `disk` maps a user / plugin skill or command name to its description (or "").
 */
export function ccOwnCommands(items, { hasString, disk = new Map() }) {
  const out = new Map();
  for (const it of items) {
    const name = it.name.replace(/^\//, "");
    if (!name || name.includes(":")) continue;
    if (it.source && it.source !== "claude-code") continue;
    if (!hasString(name)) continue;
    const description = ACCOUNT_NEUTRAL[name] ?? normalizeDescription(it.description ?? "");
    if (disk.has(name)) {
      const own = squash(disk.get(name) ?? "");
      const shown = squash(description).replace(/…$/, "").slice(0, 40);
      if (!shown || own.startsWith(shown)) continue;
    }
    const aliases = (it.aliases ?? []).filter((a) => a && !a.includes(":") && a !== name);
    out.set(name, { name, description, ...(aliases.length ? { aliases: [...new Set(aliases)].sort() } : {}) });
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Numeric version order (`2.1.10` after `2.1.9`). */
export function versionCmp(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** The Rust pointer: one `include_str!` per version file, oldest first, formatted as rustfmt leaves it. */
export function rustPointer(versions) {
  const sorted = [...versions].sort(versionCmp);
  const file = (v) => `include_str!("../../src/generated/cc-slash-commands.${v}.json")`;
  // rustfmt lays a one-element array out differently from a longer one; both are written its way,
  // so `cargo fmt --check` stays green after a regeneration.
  const body =
    sorted.length === 1
      ? `&[(\n    "${sorted[0]}",\n    ${file(sorted[0])},\n)]`
      : `&[\n${sorted.map((v) => `    (\n        "${v}",\n        ${file(v)},\n    ),\n`).join("")}]`;
  return (
    "// GENERATED by scripts/cc-slash-commands.mjs - do not edit.\n" +
    "// Claude Code's own `/` list per version (built-in commands and bundled skills), captured from\n" +
    "// its TUI menu by the cc-update probe. `include_str!` needs literal paths, so this file is\n" +
    "// rewritten with every new version's list.\n" +
    `pub const CC_SLASH_LISTS: &[(&str, &str)] = ${body};\n`
  );
}

function frontmatterDescription(file) {
  try {
    const text = readFileSync(file, "utf8");
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    return /^description:\s*(.*)$/m.exec(fm)?.[1]?.replace(/^["']|["']$/g, "") ?? "";
  } catch {
    return "";
  }
}

/** Every skill (`<name>/SKILL.md`) and command (`*.md`) the capturing user has on disk. */
function diskCommands(home) {
  const found = new Map();
  const skills = (dir, depth) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const sub = join(dir, e.name);
      if (existsSync(join(sub, "SKILL.md"))) found.set(e.name, frontmatterDescription(join(sub, "SKILL.md")));
      else if (depth > 0) skills(sub, depth - 1);
    }
  };
  const commands = (dir) => {
    try {
      for (const f of readdirSync(dir)) if (f.endsWith(".md")) found.set(f.slice(0, -3), frontmatterDescription(join(dir, f)));
    } catch {
      /* no such folder */
    }
  };
  const claude = join(home, ".claude");
  skills(join(claude, "skills"), 3);
  commands(join(claude, "commands"));
  try {
    const installed = JSON.parse(readFileSync(join(claude, "plugins", "installed_plugins.json"), "utf8"));
    for (const entries of Object.values(installed.plugins ?? {})) {
      for (const e of entries ?? []) {
        if (!e.installPath) continue;
        skills(join(e.installPath, "skills"), 0);
        commands(join(e.installPath, "commands"));
        try {
          for (const ext of readdirSync(join(e.installPath, "extensions"))) {
            skills(join(e.installPath, "extensions", ext, "skills"), 0);
            commands(join(e.installPath, "extensions", ext, "commands"));
          }
        } catch {
          /* no extensions */
        }
      }
    }
  } catch {
    /* no plugins */
  }
  return found;
}

/** B851: does the version's binary name this command? `older` = the names of the newest older list. Pure. */
export function namesCommand(bundle, older, disk) {
  const compiled = !bundle.includes('"code-review"');
  return (n) => bundle.includes(`"${n}"`) || (compiled && (older.has(n) || (!disk.has(n) && bundle.includes(n))));
}

/** The command names of the newest committed list older than `version`. */
function olderNames(version) {
  const older = readdirSync(OUT_DIR).map((n) => FILE_RE.exec(n)?.[1]).filter((v) => v && versionCmp(v, version) < 0).sort(versionCmp).at(-1);
  return new Set(older ? JSON.parse(readFileSync(join(OUT_DIR, `cc-slash-commands.${older}.json`), "utf8")).commands.map((c) => c.name) : []);
}

function binaryFor(version, explicit) {
  if (explicit) return explicit;
  const candidates = [
    join(homedir(), ".local", "share", "claude", "versions", version),
    join(homedir(), ".local", "share", "claude", "versions", `${version}.exe`),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

function main() {
  const args = process.argv.slice(2);
  const binAt = args.indexOf("--bin");
  const explicitBin = binAt >= 0 ? args.splice(binAt, 2)[1] : null;
  const capturePath = args[0];
  if (!capturePath) {
    console.error("usage: node scripts/cc-slash-commands.mjs <capture.json> [--bin <claude binary>]");
    process.exit(2);
  }
  const capture = JSON.parse(readFileSync(capturePath, "utf8"));
  const version = capture.ccVersion;
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`capture has no ccVersion (${version})`);
  const bin = binaryFor(version, explicitBin);
  if (!bin) throw new Error(`no Claude Code ${version} binary found; pass --bin <path>`);
  const bundle = readFileSync(bin, { encoding: "latin1" });
  const disk = diskCommands(homedir());
  const commands = ccOwnCommands(capture.items ?? [], { hasString: namesCommand(bundle, olderNames(version), disk), disk });
  const file = join(OUT_DIR, `cc-slash-commands.${version}.json`);
  const doc = {
    $comment:
      "GENERATED by scripts/cc-slash-commands.mjs from the cc-update probe's capture of Claude Code's `/` menu: its built-in commands and bundled skills only (no plugin, user or project rows). Regenerate, do not edit.",
    ccVersion: version,
    commands,
  };
  writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  const versions = readdirSync(OUT_DIR)
    .map((n) => FILE_RE.exec(n)?.[1])
    .filter(Boolean);
  writeFileSync(RUST_POINTER, rustPointer(versions), "utf8");
  const dropped = (capture.items ?? []).length - commands.length;
  console.log(`cc-slash-commands: wrote ${file} - ${commands.length} rows of Claude Code ${version} (${dropped} dropped); pointer lists ${versions.length} version(s)`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
