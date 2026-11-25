#!/usr/bin/env node
/**
 * cc-capabilities.mjs — extract what the INSTALLED Claude Code binary knows, into one manifest.
 *
 * ## The disease this treats (T1645)
 *
 * A value the CLI already knows, transcribed by hand into launcher source, with no owner and no
 * expiry — and a `_ => {}` arm that makes CC's next addition disappear in silence. Nine one-off
 * fixes leave the tenth to rot identically: `MODEL_ALLOWED` dropped the owner's most-used model,
 * `EFFORT_ALLOWED` carried an invented `auto`, and the hook-event list knew 1 of 33.
 *
 * ## What this is NOT
 *
 * Not a mirror of Claude Code. Three sourcing policies are declared PER ENTRY, and the manifest
 * records which one applies:
 *   - `discover` — read at RUNTIME, never frozen here (models: `~/.claude.json` usage + the CLI as
 *     the authority. s790 deleted the model allow-list on purpose; a snapshot would resurrect it).
 *   - `pin`      — snapshot + drift gate, because no runtime API exposes it (effort levels, hook
 *     events, CLI flags).
 *   - `hardcode` — deliberately frozen because our OWN code is coupled to the value
 *     (`--input-format` / `--output-format`: the stream parser is written against those exact
 *     strings, so discovering a new one would let the GUI offer something it cannot render).
 *
 * Deliberately NOT extracted, each with the measurement that says why (KNOWN_ISSUES § s797):
 *   - slash commands — only 5 of ~129 spell their name as a literal (`userFacingName(){return"x"}`)
 *     in 2.1.269; the rest compute it. A partial list is WORSE than none: it would let a session
 *     "verify" the launcher's builtins against an incomplete set and delete live commands as dead.
 *     (B270: the complete list comes from Claude Code's TUI menu instead - the cc-update probe
 *     captures it and `scripts/cc-slash-commands.mjs` keeps it per version.)
 *   - a per-model effort capability table — CC keeps `effortUnsupportedModels` as a runtime-learned
 *     Set and RETRIES the same turn without the flag, so an unsupported level costs one round-trip
 *     and no error. Pinning another program's model table is the exact drift this file exists to
 *     prevent.
 *
 * ## Usage
 *   node scripts/cc-capabilities.mjs           # write src/generated/cc-capabilities.<version>.json
 *   node scripts/cc-capabilities.mjs --check    # re-extract and diff against the committed file
 *   node scripts/cc-capabilities.mjs --print    # dump the extraction to stdout
 *
 * The drift gate has its own entrypoint, `scripts/cc-drift-gate.mjs`, which runs this file in
 * `--check` mode — same code, one obvious name to run in CI.
 *
 * Exit codes: 0 = ok / no drift (or no binary: reported, not failed), 1 = drift, 2 = extraction
 * failed against a binary that IS present.
 *
 * ## Anchoring rule (learned the hard way)
 *
 * Anchor on CONTENT, never on identifiers. The bundle is minified and its variable names change
 * between patch releases; the STRINGS do not.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
// `CC_MANIFEST_DIR` exists so the drift gate can be TESTED: a test copies the manifest to a temp
// dir, edits one value and points the gate there, which is the only way to prove the gate actually
// fails on drift rather than merely exiting 0 for its own reasons (it did exactly that until s847).
// Unset in every real run.
const OUT_DIR = process.env.CC_MANIFEST_DIR || join(LAUNCHER, "src", "generated");

// s847 (T1645 acceptance 2) — the manifest carries the CC version IN ITS NAME, so a reader sees
// which binary it was extracted from without opening it, and a CC upgrade lands in git as a
// rename rather than as an invisible in-place edit. Nothing imports the versioned file directly:
// `cc-capabilities.data.ts` is a one-line GENERATED pointer, rewritten with it, so there is still
// exactly one path from code to the manifest and it cannot go stale independently.
const MANIFEST_RE = /^cc-capabilities\.(\d+\.\d+\.\d+)\.json$/;
const POINTER_FILE = join(OUT_DIR, "cc-capabilities.data.ts");
// The Rust side reads the same manifest through `include_str!`, which needs a literal path — so it
// gets the same treatment as the TS pointer: one generated line, rewritten with the manifest.
const RUST_POINTER_FILE = join(LAUNCHER, "src-tauri", "src", "cc_capabilities_manifest.rs");

/** Every committed versioned manifest, newest name last. More than one = a botched regeneration. */
function committedManifests() {
  if (!existsSync(OUT_DIR)) return [];
  return readdirSync(OUT_DIR)
    .filter((n) => MANIFEST_RE.test(n))
    .sort();
}

function manifestPath(version) {
  return join(OUT_DIR, `cc-capabilities.${version}.json`);
}

const args = process.argv.slice(2);
const MODE = args.includes("--check") ? "check" : args.includes("--print") ? "print" : "write";

/** Where the `claude` CLI lives, or null. Mirrors the launcher's own resolution order, loosely. */
export function findClaudeBinary() {
  const candidates = [];
  if (process.env.CLAUDE_BIN) candidates.push(process.env.CLAUDE_BIN);
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  if (home) {
    candidates.push(join(home, ".local", "bin", "claude"));
    candidates.push(join(home, ".local", "bin", "claude.exe"));
    candidates.push(join(home, "AppData", "Local", "Programs", "claude", "claude.exe"));
  }
  for (const c of candidates) {
    try {
      if (existsSync(c)) return c;
    } catch {
      /* unreadable candidate — keep looking */
    }
  }
  // PATH lookup, last: `which`/`where` shells out, and the explicit paths above are cheaper.
  for (const [cmd, arg] of [
    ["which", "claude"],
    ["where", "claude"],
  ]) {
    try {
      const out = execFileSync(cmd, [arg], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const first = out.split(/\r?\n/).find((l) => l.trim());
      if (first && existsSync(first.trim())) return first.trim();
    } catch {
      /* not this one */
    }
  }
  return null;
}

function versionOf(bin) {
  try {
    const out = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 20_000 });
    return (out.match(/\d+\.\d+\.\d+/) ?? ["unknown"])[0];
  } catch {
    return "unknown";
  }
}

/**
 * The binary is a ~200 MB single-file executable with the JS bundle inside. Reading it as latin1
 * keeps every byte addressable as one char (no UTF-8 replacement), which is what the anchors need.
 */
function readBundle(bin) {
  return readFileSync(bin, { encoding: "latin1" });
}

// ── extractors ─────────────────────────────────────────────────────────────────────────────────
// Each returns `{ value, source }` — `source` is the anchor, so a future reader can re-run the
// same grep by hand and see for themselves.

/** `--effort`'s accepted levels: the authoritative array literal, verbatim. */
function extractEffortLevels(bundle) {
  const m = bundle.match(/\["low","medium","high","xhigh","max"\]/);
  if (!m) return null;
  return {
    value: ["low", "medium", "high", "xhigh", "max"],
    source: 'array literal ["low","medium","high","xhigh","max"]',
  };
}

/**
 * Hook events: CC carries several subsets; the LONGEST array anchored on the first four names is
 * the complete one. Taking the longest is the whole trick — a shorter subset would silently pass.
 */
function extractHookEvents(bundle) {
  const re = /"PreToolUse","PostToolUse","PostToolUseFailure"[^\]]{0,2000}/g;
  let best = null;
  for (const m of bundle.matchAll(re)) {
    if (!best || m[0].length > best.length) best = m[0];
  }
  if (!best) return null;
  const names = [...best.matchAll(/"([A-Z][A-Za-z]+)"/g)].map((m) => m[1]);
  // Dedupe, keep order.
  const seen = new Set();
  const value = names.filter((n) => (seen.has(n) ? false : (seen.add(n), true)));
  return {
    value,
    source: 'longest array anchored on "PreToolUse","PostToolUse","PostToolUseFailure"',
  };
}

/** Every `--flag` the CLI registers via `.option("--flag …")`. */
function extractCliFlags(bundle) {
  const names = new Set();
  for (const m of bundle.matchAll(/\.option\("(--[a-z][a-z0-9-]*)/g)) names.add(m[1]);
  if (names.size === 0) return null;
  return { value: [...names].sort(), source: '.option("--<flag>' };
}

/**
 * Flags hidden from `--help` by `.hideHelp()`. A FLOOR, not a total: only the
 * `"--flag","description").hideHelp()` construction is matchable with a content anchor — other
 * registration shapes exist and are not counted. Labelled as a floor in the manifest so nobody
 * quotes it as "the number of hidden flags".
 */
function extractHiddenFlagsFloor(bundle) {
  const names = new Set();
  for (const m of bundle.matchAll(/"(--[a-z][a-z0-9-]*)"[^)]{0,160}\)\.hideHelp\(\)/g)) {
    names.add(m[1]);
  }
  return { value: [...names].sort(), source: '"--<flag>","<desc>").hideHelp() — a FLOOR' };
}

/**
 * The per-model CAPABILITY registry (s847), read from Claude Code's baked-in MODEL CATALOG.
 *
 * The bundle carries one catalog object: `pricing_tiers:{tier_5_25:{input:5,output:25,...},...},
 * models:[{id:"claude-<family>-<n>",family:"...",display_name:"...",context:{window:1e6,...},
 * pricing:"tier_5_25",capabilities:[...],default_effort:"high",...},...],aliases:{<alias>:{default:
 * "claude-...",...},...}`. T1810 reads all three parts: the rows (name, window, default effort,
 * capabilities), the price tiers the rows point at, and where each family alias resolves today.
 *
 * This REVERSES the s829 decision not to build per-model effort, and the reason it reverses is a
 * measurement, not a preference: that decision rested on "a registry here would be a snapshot of
 * someone else's table", which is true of a HAND-COPIED table and is exactly what this file is not.
 * The table is read out of the installed binary and gated against it like every other entry.
 *
 * What it must NOT become is the s790 allow-list. So the contract on the consuming side is: a
 * model PRESENT here is scoped by its capabilities; a model ABSENT (a new flagship, a provider id,
 * anything unrecognised) keeps full behaviour and every level. Absence never subtracts.
 *
 * The same parser runs at RUNTIME in the launcher (`src-tauri/src/model_catalog.rs`), so a model
 * Claude Code ships after this manifest was generated still appears with its window, effort and
 * price. Both implementations are held to one fixture (`src/__tests__/fixtures/cc-model-catalog.*`).
 */
export const CATALOG_ANCHOR = "pricing_tiers:{";
/** How much text after the anchor the catalog may span (2.1.280: ~30 KB). */
export const CATALOG_WINDOW = 256 * 1024;

/** Text between the first `from` and the next `stop` (within `max` chars), or null. */
function between(text, from, stop, max = 400) {
  const i = text.indexOf(from);
  if (i < 0) return null;
  const rest = text.slice(i + from.length, i + from.length + max);
  const j = rest.indexOf(stop);
  return j < 0 ? null : rest.slice(0, j);
}

/** A plain decimal or exponent number (`200000`, `1e6`, `0.2`), or null. */
function num(raw) {
  if (raw === null) return null;
  const v = raw.trim();
  return /^[0-9.]+(e[0-9]+)?$/.test(v) ? Number(v) : null;
}

/**
 * Parse the catalog out of a text that contains `CATALOG_ANCHOR`. Pure; returns null when the
 * anchor or the model list is missing. Each row is bounded by the next row's start, so a field one
 * row lacks is never read from its neighbour (the fixed 2000-char slice before T1810 could).
 */
/** B91: the `key:{...}` entries at depth 0 of an object's text, each with its inner text. */
function topLevelObjects(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const m = /([a-z0-9_]+):\{/g;
    m.lastIndex = i;
    const hit = m.exec(text);
    if (!hit) break;
    let depth = 1;
    let k = hit.index + hit[0].length;
    for (; k < text.length && depth > 0; k++) {
      if (text[k] === "{") depth++;
      else if (text[k] === "}") depth--;
    }
    if (depth !== 0) break;
    out.push({ key: hit[1], body: text.slice(hit.index + hit[0].length, k - 1) });
    i = k;
  }
  return out;
}

export function parseModelCatalog(text) {
  const start = text.indexOf(CATALOG_ANCHOR);
  if (start < 0) return null;
  const modelsAt = text.indexOf('models:[{id:"claude-', start);
  if (modelsAt < 0) return null;
  const pricingTiers = [];
  const tierText = text.slice(start + CATALOG_ANCHOR.length, modelsAt);
  // B91 (2.1.295): a tier can nest an object - `haiku_55:{input:0.1,...,long_prompt:{
  // above_prompt_tokens:1e5,input:0.5,...}}` - so the table is walked by brace depth; a flat
  // `[^{}]*` match skipped haiku_55 and read its `long_prompt` as a tier of its own.
  for (const { key, body: raw } of topLevelObjects(tierText)) {
    const nested = topLevelObjects(raw);
    const flat = `,${nested.reduce((b, n) => b.replace(`${n.key}:{${n.body}}`, ""), raw)},`;
    const input = num(between(flat, ",input:", ","));
    const output = num(between(flat, ",output:", ","));
    if (input === null || output === null) continue;
    const tier = { tier: key, input, output, cacheRead: num(between(flat, ",cache_read:", ",")) };
    const long = nested.find((n) => n.key === "long_prompt");
    if (long) {
      const lb = `,${long.body},`;
      const above = num(between(lb, ",above_prompt_tokens:", ","));
      const li = num(between(lb, ",input:", ","));
      const lo = num(between(lb, ",output:", ","));
      if (above !== null && li !== null && lo !== null) {
        tier.longPrompt = { aboveTokens: above, input: li, output: lo, cacheRead: num(between(lb, ",cache_read:", ",")) };
      }
    }
    pricingTiers.push(tier);
  }
  let aliasesAt = text.indexOf("],aliases:{", modelsAt);
  if (aliasesAt < 0) aliasesAt = text.length;
  const starts = [];
  for (let i = text.indexOf('{id:"claude-', modelsAt); i >= 0 && i < aliasesAt; ) {
    starts.push(i);
    i = text.indexOf('{id:"claude-', i + 1);
  }
  const models = [];
  const seen = new Set();
  starts.forEach((at, n) => {
    const row = text.slice(at, n + 1 < starts.length ? starts[n + 1] : aliasesAt);
    const id = between(row, '{id:"', '"');
    if (!id || seen.has(id)) return;
    seen.add(id);
    const ctx = between(row, "context:{", "}");
    const caps = between(row, "capabilities:[", "]", 2000);
    models.push({
      id,
      family: between(row, 'family:"', '"'),
      display: between(row, 'display_name:"', '"'),
      // `1e6` in the source; a number here so a consumer never re-parses it.
      window: ctx === null ? null : num(between(`,${ctx},`, ",window:", ",")),
      pricing: between(row, 'pricing:"', '"'),
      capabilities: caps ? caps.split(",").map((c) => c.replace(/"/g, "")).filter(Boolean) : [],
      defaultEffort: between(row, 'default_effort:"', '"'),
    });
  });
  const aliases = [];
  let aliasText = text.slice(aliasesAt, aliasesAt + 8000);
  const aliasEnd = aliasText.indexOf("},defaults:");
  if (aliasEnd >= 0) aliasText = aliasText.slice(0, aliasEnd);
  for (const m of aliasText.matchAll(/([a-z][a-z0-9_]*):\{default:"([^"]+)"/g)) {
    aliases.push({ alias: m[1], target: m[2] });
  }
  if (models.length === 0) return null;
  return { models, pricingTiers, aliases };
}

function extractModelCatalog(bundle) {
  const at = bundle.indexOf(CATALOG_ANCHOR);
  if (at < 0) return null;
  const catalog = parseModelCatalog(bundle.slice(at, at + CATALOG_WINDOW));
  if (!catalog) return null;
  return {
    value: catalog,
    source: 'the baked model catalog: pricing_tiers:{...},models:[{id:"claude-..."}],aliases:{...}',
  };
}

export function extract(bin) {
  const bundle = readBundle(bin);
  const effort = extractEffortLevels(bundle);
  const hooks = extractHookEvents(bundle);
  const flags = extractCliFlags(bundle);
  const hidden = extractHiddenFlagsFloor(bundle);
  const catalog = extractModelCatalog(bundle);
  const missing = [];
  if (!effort) missing.push("effortLevels");
  if (!hooks) missing.push("hookEvents");
  if (!flags) missing.push("cliFlags");
  if (!catalog) missing.push("modelCapabilities");
  else {
    if (catalog.value.pricingTiers.length === 0) missing.push("modelPricingTiers");
    if (catalog.value.aliases.length === 0) missing.push("modelAliases");
  }
  return {
    manifest: {
      $comment:
        "GENERATED by scripts/cc-capabilities.mjs from the INSTALLED claude binary. Do not edit by " +
        "hand: the drift gate (src/__tests__/cc-drift.test.ts) compares this file against a fresh " +
        "extraction and fails on any difference. Regenerate with `node scripts/cc-capabilities.mjs`.",
      ccVersion: versionOf(bin),
      entries: {
        effortLevels: {
          policy: "pin",
          why: "`--effort`'s enum is exposed on no runtime API; `claude --help` prints the flag, not its values.",
          source: effort?.source ?? null,
          value: effort?.value ?? [],
        },
        hookEvents: {
          policy: "pin",
          why: "no runtime API lists hook events; the launcher knew 1 of them before this manifest.",
          source: hooks?.source ?? null,
          value: hooks?.value ?? [],
        },
        cliFlags: {
          policy: "pin",
          why: "`claude --help` covers a subset; the launcher emits flags that --help does not print.",
          source: flags?.source ?? null,
          value: flags?.value ?? [],
        },
        hiddenFlagsFloor: {
          policy: "pin",
          why: "flags hidden from --help. A FLOOR: only one registration shape is content-anchorable.",
          source: hidden.source,
          value: hidden.value,
        },
        modelCapabilities: {
          policy: "pin",
          why:
            "CC's own per-model registry, in the bundle: which efforts a model HAS (`effort`, " +
            "`max_effort`, `xhigh_effort`), its default effort and its context window. No runtime " +
            "API exposes it. It is NOT an allow-list and must never be used as one: a model absent " +
            "from this table keeps full behaviour and every level — absence never subtracts. That " +
            "rule is what separates it from the s790 allow-list, and it is enforced by a test.",
          source: catalog?.source ?? null,
          value: catalog?.value.models ?? [],
        },
        modelPricingTiers: {
          policy: "pin",
          why:
            "CC's own price table (USD per MTok), which each model row names by key (`pricing`). " +
            "Read so a new model's cost is right without a launcher edit; `src/data/model-prices.json` " +
            "carries only the fallback for a model no catalog describes.",
          source: catalog?.source ?? null,
          value: catalog?.value.pricingTiers ?? [],
        },
        modelAliases: {
          policy: "pin",
          why:
            "Where each family alias (`opus`, `sonnet`, ...) resolves in this CC version, so a bare " +
            "alias is answered with its target's window and price instead of a guess.",
          source: catalog?.source ?? null,
          value: catalog?.value.aliases ?? [],
        },
        models: {
          policy: "discover",
          why:
            "s790 DELETED the model allow-list after it dropped the owner's most-used model. CC resolves " +
            "aliases server-side and keeps no local manifest either, so the launcher carries the name " +
            "through and lets the CLI be the authority. A snapshot here would resurrect the defect.",
          source: null,
          value: [],
        },
        streamFormats: {
          policy: "hardcode",
          why:
            "`--input-format`/`--output-format` are frozen ON PURPOSE: the stream parser is written " +
            "against these exact values, so discovering a new one would let the GUI offer something it " +
            "cannot render. The gate WARNS about these, it never adopts.",
          source: "src/lib/stream-json.ts + sessions.rs spawn args",
          value: ["stream-json"],
        },
      },
    },
    missing,
  };
}

function stable(json) {
  return JSON.stringify(json, null, 2) + "\n";
}

function main() {
  const bin = findClaudeBinary();
  if (!bin) {
    // Not a failure: a fresh clone on a machine without Claude Code must not fail a build.
    console.log("cc-capabilities: no `claude` binary found — nothing extracted, manifest untouched.");
    process.exit(0);
  }
  let extracted;
  try {
    extracted = extract(bin);
  } catch (err) {
    console.error(`cc-capabilities: extraction FAILED against ${bin}: ${String(err)}`);
    process.exit(2);
  }
  const { manifest, missing } = extracted;
  if (missing.length > 0) {
    console.error(
      `cc-capabilities: anchors matched NOTHING for: ${missing.join(", ")} (binary ${bin}, ` +
        `version ${manifest.ccVersion}). An extractor that silently returns empty is the failure ` +
        `this file exists to prevent — fix the anchor, do not commit an empty entry.`,
    );
    process.exit(2);
  }
  const text = stable(manifest);
  if (MODE === "print") {
    process.stdout.write(text);
    process.exit(0);
  }
  if (MODE === "check") {
    const found = committedManifests();
    if (found.length === 0) {
      console.error(
        `cc-capabilities: no committed manifest (cc-capabilities.<version>.json) in ${OUT_DIR} — ` +
          "run without --check.",
      );
      process.exit(1);
    }
    if (found.length > 1) {
      // Two versioned manifests side by side means a regeneration left the old one behind, and the
      // pointer alone then decides which the app reads — the "which copy is live" question this
      // file exists to remove. Fail loudly rather than diff an arbitrary one.
      console.error(`cc-capabilities: ${found.length} manifests present (${found.join(", ")}) — keep one.`);
      process.exit(1);
    }
    const committed = readFileSync(join(OUT_DIR, found[0]), "utf8");
    const a = JSON.parse(committed);
    const b = JSON.parse(text);
    // The version and the extraction timestamp are expected to move; the VALUES are the contract.
    const diffs = [];
    for (const key of new Set([...Object.keys(a.entries ?? {}), ...Object.keys(b.entries ?? {})])) {
      const av = JSON.stringify(a.entries?.[key]?.value ?? null);
      const bv = JSON.stringify(b.entries?.[key]?.value ?? null);
      if (av !== bv) diffs.push(`  ${key}:\n    committed: ${av}\n    installed: ${bv}`);
    }
    if (a.ccVersion !== b.ccVersion) {
      console.log(`cc-capabilities: manifest pinned at ${a.ccVersion}, installed ${b.ccVersion}`);
    }
    if (diffs.length > 0) {
      console.error(
        `cc-capabilities: DRIFT between the committed manifest and claude ${b.ccVersion}:\n${diffs.join("\n")}\n` +
          "Regenerate with `node scripts/cc-capabilities.mjs` and review what changed.",
      );
      process.exit(1);
    }
    console.log(`cc-capabilities: no drift (claude ${b.ccVersion}).`);
    process.exit(0);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const outFile = manifestPath(manifest.ccVersion);
  // The previous version's file goes first: two manifests side by side is the "which copy is live"
  // question back again, and git shows the pair as a rename when the content is close.
  for (const name of committedManifests()) {
    if (join(OUT_DIR, name) !== outFile) rmSync(join(OUT_DIR, name));
  }
  writeFileSync(outFile, text, "utf8");
  writeFileSync(
    POINTER_FILE,
    "// GENERATED by scripts/cc-capabilities.mjs — do not edit.\n" +
      "// The one import of the versioned manifest, rewritten whenever it is regenerated, so that no\n" +
      "// hand-maintained file has to name a Claude Code version.\n" +
      `export { default } from "./cc-capabilities.${manifest.ccVersion}.json";\n`,
    "utf8",
  );
  writeFileSync(
    RUST_POINTER_FILE,
    "// GENERATED by scripts/cc-capabilities.mjs — do not edit.\n" +
      "// `include_str!` needs a literal path and the manifest's name carries the CC version, so\n" +
      "// this one line is regenerated with it. A missing manifest fails the BUILD, which is the\n" +
      "// point: the Rust side must never spawn a session against a manifest that is not there.\n" +
      // One line, the way rustfmt leaves it (a two-line form failed `cargo fmt --check` after
      // every regeneration).
      `pub const CC_CAPABILITIES_JSON: &str = include_str!("../../src/generated/cc-capabilities.${manifest.ccVersion}.json");\n`,
    "utf8",
  );
  console.log(
    `cc-capabilities: wrote ${outFile} from claude ${manifest.ccVersion} — ` +
      `${manifest.entries.effortLevels.value.length} effort levels, ` +
      `${manifest.entries.hookEvents.value.length} hook events, ` +
      `${manifest.entries.cliFlags.value.length} flags, ` +
      `${manifest.entries.hiddenFlagsFloor.value.length} hidden (floor).`,
  );
}

// s847 (T1645) — `file://${process.argv[1]}` NEVER matches on Windows: argv[1] arrives as
// `scripts\cc-capabilities.mjs` (relative, backslashes) while `import.meta.url` is a resolved
// `file:///C:/...` URL. So this script did nothing at all on the owner's machine: `pnpm cc:drift`
// printed nothing and exited 0, and the opt-in live half of `cc-drift.test.ts` shelled out to it
// and read that 0 as "no drift". The gate built to catch stale copies was itself the stalest kind
// of green. `pathToFileURL` resolves relative paths and encodes drive letters the same way Node
// builds `import.meta.url`.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
