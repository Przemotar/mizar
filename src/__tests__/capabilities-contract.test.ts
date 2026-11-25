// B8 (s813-batch) — the CAPABILITY ↔ CALL-SITE contract.
//
// WHY THIS FILE EXISTS
//
// A Tauri v2 JS API call that has no matching permission in `src-tauri/capabilities/` does not fail
// to compile, does not fail any of the 900+ unit tests, and does not fail the build. It fails at
// RUNTIME, as a rejected promise, on the user's machine. And because essentially every call site in
// this app is `void someCall()` or sits in an empty `catch`, that rejection is invisible: the button
// simply does nothing.
//
// This class has now bitten TWICE, both times costing a live debugging session:
//
//   * s691 — `window.confirm` shimmed to the dialog plugin and the runtime ACL rejected it
//     ("dialog.confirm not allowed. Command not found"). Recorded in `lib/close-guard.ts`.
//   * s813 — `getCurrentWindow().destroy()` was rejected with "window|destroy not allowed by ACL".
//     capabilities carried `core:window:allow-close` but never `allow-destroy`, so EVERY close path
//     ended in a swallowed exception and the window became UNCLOSABLE. It took a CDP probe against
//     the real exe to find a one-line permission gap.
//
// Both were one missing string in one JSON file, and both were findable statically. So:
//
//   the permission list and the code that depends on it are checked against each other, here,
//   at `pnpm test` speed, on the commit that introduces the gap.
//
// SCOPE, STATED HONESTLY. This checks the CORE window/webview/event surface plus plugin-module
// imports — the calls whose permission names are derivable from the source text. It cannot see a
// permission required by a plugin's internals, and it does not attempt to. It is a floor, not a
// proof; the runtime half is `e2e/lifecycle-probe.mjs`, which fails on any "not allowed by ACL"
// string appearing in the console of a real run.

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SRC = join(ROOT, "src");
const CAPS_DIR = join(ROOT, "src-tauri", "capabilities");

// ─────────────────────────────────────────────────────────────────────────────
// Load the granted permission set
// ─────────────────────────────────────────────────────────────────────────────

interface Capability {
  permissions: Array<string | { identifier: string }>;
  windows?: string[];
}

function grantedPermissions(): Set<string> {
  const out = new Set<string>();
  for (const f of readdirSync(CAPS_DIR).filter((n) => n.endsWith(".json"))) {
    const cap = JSON.parse(readFileSync(join(CAPS_DIR, f), "utf8")) as Capability;
    for (const p of cap.permissions ?? []) {
      out.add(typeof p === "string" ? p : p.identifier);
    }
  }
  return out;
}

const GRANTED = grantedPermissions();

/**
 * `core:window:default` (and friends) expand into a set of allow-* permissions. Tauri's generated
 * ACL manifest is the authority on that expansion, so the defaults are resolved from it rather than
 * hardcoded — a Tauri upgrade that changes what `default` covers must move this test, not silently
 * widen it.
 */
const GEN_DIR = join(ROOT, "src-tauri", "gen");
const MANIFEST_PATH = join(GEN_DIR, "schemas", "acl-manifests.json");
/** s829 — `src-tauri/gen/` is written by the Tauri build script, i.e. it does not exist until the
 *  first `cargo build`. A checkout that has never built Rust is a legitimate state (a new user
 *  running `pnpm install && pnpm test` is in it), so the manifest assertion below SKIPS there and
 *  FAILS once the dir exists — which separates "not built yet" from "the build produced garbage".
 *  Before this, a cold clone's frontend suite was red on an untouched tree. */
const RUST_HAS_BEEN_BUILT = existsSync(GEN_DIR);

function resolveDefault(namespace: string): Set<string> {
  const manifestPath = MANIFEST_PATH;
  const out = new Set<string>();
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
      string,
      { default_permission?: { permissions?: string[] } }
    >;
    const entry = manifest[namespace] ?? manifest[namespace.replace(/^core:/, "")];
    for (const p of entry?.default_permission?.permissions ?? []) {
      out.add(p.startsWith("allow-") ? p : `allow-${p}`);
    }
  } catch {
    // No generated manifest (a clean checkout before the first cargo build) — the explicit
    // allow-* grants below still carry the test; see `the_generated_acl_manifest_is_present`.
  }
  return out;
}

/** B220: `core:default` is a set of sets (`core:image:default`, `core:window:default`, ...), read
 *  from the same manifest; empty before the first cargo build. */
function coreDefaultSets(): Set<string> {
  try {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Record<
      string,
      { default_permission?: { permissions?: string[] } }
    >;
    return new Set(manifest.core?.default_permission?.permissions ?? []);
  } catch {
    return new Set();
  }
}

function isAllowed(namespace: string, command: string): boolean {
  const kebab = command.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  if (GRANTED.has(`${namespace}:allow-${kebab}`)) return true;
  const defaultGranted =
    GRANTED.has(`${namespace}:default`) ||
    (namespace.startsWith("core:") && GRANTED.has("core:default") && coreDefaultSets().has(`${namespace}:default`));
  if (defaultGranted && resolveDefault(namespace).has(`allow-${kebab}`)) {
    return true;
  }
  return false;
}

/** The windows a permission is granted to, over every capability file. */
function windowsGranted(permission: string): Set<string> {
  const out = new Set<string>();
  for (const f of readdirSync(CAPS_DIR).filter((n) => n.endsWith(".json"))) {
    const cap = JSON.parse(readFileSync(join(CAPS_DIR, f), "utf8")) as Capability;
    if ((cap.permissions ?? []).some((p) => (typeof p === "string" ? p : p.identifier) === permission)) {
      for (const w of cap.windows ?? []) out.add(w);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Scan the frontend
// ─────────────────────────────────────────────────────────────────────────────

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      sourceFiles(p, acc);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      acc.push(p);
    }
  }
  return acc;
}

const FILES = sourceFiles(SRC).map((path) => ({
  path: path.slice(ROOT.length + 1).replace(/\\/g, "/"),
  text: readFileSync(path, "utf8"),
}));

/** Window/webview methods invoked on the current window, with the file that calls them. */
function windowCalls(): Array<{ method: string; file: string }> {
  const out: Array<{ method: string; file: string }> = [];
  for (const { path, text } of FILES) {
    for (const m of text.matchAll(/getCurrentWindow\(\)\s*\.\s*([a-zA-Z]+)/g)) {
      out.push({ method: m[1], file: path });
    }
  }
  return out;
}

/** Methods that are NOT ACL-gated commands (event subscriptions on the window object). */
const NON_COMMAND_WINDOW_METHODS = new Set(["onCloseRequested", "onResized", "onMoved", "listen", "once"]);

describe("capabilities ↔ call sites", () => {
  it("the capability files parse and grant something", () => {
    expect(GRANTED.size).toBeGreaterThan(5);
  });

  it.skipIf(!RUST_HAS_BEEN_BUILT)(
    "the generated ACL manifest is present (default-permission expansion is real)",
    () => {
      // Without it, `*:default` cannot be resolved and this test silently weakens to "explicit
      // allow-* grants only". Better to say so than to pass for the wrong reason.
      // Skipped — never failed — on a checkout that has not run `cargo build` yet (s829).
      expect(
        resolveDefault("core:window").size,
        `src-tauri/gen exists but ${MANIFEST_PATH} carries no core:window defaults — the Tauri ` +
          "build script ran and produced an unusable manifest; the ACL checks below are now " +
          "weaker than they read.",
      ).toBeGreaterThan(0);
    },
  );

  it("the frontend scan actually found the window call sites", () => {
    // A scanner that matches nothing is a test that always passes.
    expect(windowCalls().length).toBeGreaterThanOrEqual(6);
  });

  it("every getCurrentWindow() method the app calls is permitted", () => {
    const missing = windowCalls()
      .filter((c) => !NON_COMMAND_WINDOW_METHODS.has(c.method))
      .filter((c) => !isAllowed("core:window", c.method))
      .map((c) => `core:window:allow-${c.method.toLowerCase()}  (called in ${c.file})`);
    expect(
      missing,
      "these window calls have NO granting permission — they will reject at RUNTIME with " +
        "'not allowed by ACL', and every call site voids or swallows the rejection, so the " +
        "symptom is 'the button does nothing' (s813: the app became unclosable this way). " +
        "Add the permission to src-tauri/capabilities/default.json.",
    ).toEqual([]);
  });

  it("destroy() specifically is granted — the s813 regression", () => {
    // Pinned by name because losing it does not break a build or a test; it makes the window
    // impossible to close, which is the worst failure this app has shipped.
    expect(isAllowed("core:window", "destroy")).toBe(true);
    expect(isAllowed("core:window", "close")).toBe(true);
  });

  it("the taskbar / Dock calls are granted — B217 stage 3", () => {
    // `taskbar-apply.ts` calls them on a window handle (`w.setProgressBar?.(...)`), which the
    // `getCurrentWindow().x` scan above does not see, so they are pinned by name.
    expect(isAllowed("core:window", "setProgressBar")).toBe(true);
    expect(isAllowed("core:window", "setOverlayIcon")).toBe(true);
    expect(isAllowed("core:window", "setBadgeCount")).toBe(true);
  });

  it.skipIf(!RUST_HAS_BEEN_BUILT)("the overlay's Image.new is granted through core:default - B220", () => {
    // B220: the explicit `core:image:allow-new` was redundant (core:default -> core:image:default).
    expect(isAllowed("core:image", "new")).toBe(true);
  });

  it("the taskbar setters and the title go to the main window only - B220", () => {
    // Only MainShell calls them (useTaskbarAttention, useAttentionWindowTitle); a detached window
    // never draws the taskbar count. FAILS BEFORE: default.json granted them to detached_* too.
    for (const p of ["set-progress-bar", "set-overlay-icon", "set-badge-count", "set-title"]) {
      expect([...windowsGranted(`core:window:allow-${p}`)], p).toEqual(["main"]);
    }
  });

  it("confirm() is granted — the s691 regression", () => {
    // The app now uses its own modal (confirmStore) precisely because this was rejected at
    // runtime, but the grant is kept and pinned: the shim is still reachable via window.confirm.
    expect(isAllowed("dialog", "confirm")).toBe(true);
  });

  it("every plugin the frontend imports has a capability entry", () => {
    const imported = new Set<string>();
    for (const { text } of FILES) {
      for (const m of text.matchAll(/@tauri-apps\/plugin-([a-z-]+)/g)) imported.add(m[1]);
    }
    expect(imported.size).toBeGreaterThan(0);
    const missing = [...imported].filter(
      (ns) => ![...GRANTED].some((g) => g.startsWith(`${ns}:`)),
    );
    expect(missing, "plugin modules imported with no capability namespace granted").toEqual([]);
  });

  it("the window scope covers the labels the backend actually creates", () => {
    // `detach_tab_to_window` builds `detached_<label>_<id>`; a capability scoped only to "main"
    // would leave every detached window with zero permissions.
    const caps = readdirSync(CAPS_DIR)
      .filter((n) => n.endsWith(".json"))
      .map((n) => JSON.parse(readFileSync(join(CAPS_DIR, n), "utf8")) as Capability);
    const windows = caps.flatMap((c) => c.windows ?? []);
    expect(windows).toContain("main");
    expect(windows.some((w) => w.startsWith("detached_"))).toBe(true);
  });
});

describe("capabilities — the shell gap is closed by deletion", () => {
  it("no shell permission is granted and no frontend file imports the shell plugin", () => {
    // Until T1856 row 5 `claude-cli-help.ts` kept a `Command.create(...).execute()` fallback that
    // the granted `shell:default` never allowed. The fallback is deleted and so is the permission:
    // every process start goes through the Rust commands.
    expect(isAllowed("shell", "execute")).toBe(false);
    expect(FILES.filter((f) => /@tauri-apps\/plugin-shell/.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});

describe("capabilities — no plugin runs that nothing uses (B273)", () => {
  it("fs, shell and store are neither initialised, depended on, nor granted", () => {
    // B273: an initialised plugin is IPC surface; these three had no caller (and fs / shell no
    // grant), so they are gone from the builder, Cargo.toml, package.json and the capabilities.
    const lib = readFileSync(join(ROOT, "src-tauri", "src", "lib.rs"), "utf8");
    const cargo = readFileSync(join(ROOT, "src-tauri", "Cargo.toml"), "utf8");
    const pkg = readFileSync(join(ROOT, "package.json"), "utf8");
    for (const name of ["fs", "shell", "store"]) {
      expect(lib).not.toContain(`tauri_plugin_${name}::`);
      expect(cargo).not.toMatch(new RegExp(`^tauri-plugin-${name}\\s*=`, "m"));
      expect(pkg).not.toContain(`"@tauri-apps/plugin-${name}"`);
      expect([...GRANTED].filter((p) => p.startsWith(`${name}:`))).toEqual([]);
    }
  });
});
