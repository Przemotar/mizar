// B277: `pnpm release:cut <version> --title "<what it is>" [--notes <file>] [--push]` - the release
// commit the maintainer's rules describe, in one command:
//   - refuses unless the tree is clean, the branch is main, and the last green `pnpm release-check`
//     (`.release-check-green`) checked exactly this commit - nothing is released before the suite;
//   - the version in package.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml and Cargo.lock;
//   - CHANGELOG.md: a `## [<v>] - <date> (<title>)` section with the rollback line (the previous tag)
//     and the notes under it: § Unreleased's body (folded away, its heading stays on top) or a
//     --notes file (B302);
//   - KNOWN_ISSUES.md: every backlog line marked `**DONE (next release)**` becomes `**DONE (<v>)**`
//     and moves to KNOWN_ISSUES-done.md under `## Released in <v> (<date>)`;
//   - one commit "Release <v>: <title>" that names its rollback, an annotated tag `v<v>`, and with
//     `--push` the push of main and the tag.
// `--dry-run` prints what it would change and touches nothing.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * A version release:cut accepts: x.y.z, a release candidate x.y.z-rc.N (B594: the 0.2.0 candidate
 * is cut and tagged in this private repository before the public button; 0.2.0 itself stays for it),
 * or a beta x.y.z-beta.N (B630: the opt-in beta feed).
 */
export function isReleaseVersion(v) {
  return /^\d+\.\d+\.\d+(-(rc|beta)\.\d+)?$/.test(v ?? "");
}

/** B630: a beta - its feed is the moving `beta` release; the stable of its x.y.z is promoted from it. */
export function isBeta(v) {
  return /^\d+\.\d+\.\d+-beta\.\d+$/.test(v ?? "");
}

/** B630: files a stable may change after the beta it is promoted from (the release itself, the
 *  backlog, notes, the root's hidden tool folders) - nothing the app is built from. */
const PROMOTION_FREE = [/^package\.json$/, /^src-tauri\/tauri\.conf\.json$/, /^src-tauri\/Cargo\.(toml|lock)$/, /^[^/]+\.md$/, /^docs\//, /^tasks\//, /^\.[^/]+\//];

/**
 * B630 (T3 plan, his word 2026-11-24: "stable promoted from a build already run"): why a stable
 * x.y.z may not be cut, or null. With no x.y.z-beta tag it is cut as before; with one, only with
 * --from-beta naming the newest of them, and HEAD's code must be that tag's code (`changed` = the
 * paths that differ between the tag and HEAD).
 */
export function promotionProblem({ version, tags, fromBeta, changed }) {
  if (isBeta(version) || /-rc\./.test(version)) return null;
  const betas = tags
    .filter((t) => t.startsWith(`v${version}-beta.`) && isBeta(t.slice(1)))
    .sort((a, b) => Number(a.split(".").pop()) - Number(b.split(".").pop()));
  if (!betas.length) return null;
  const newest = betas.at(-1);
  if (!fromBeta) return `${newest} exists: cut ${version} from it (--from-beta ${newest}), so the stable is a build the beta already ran`;
  if (fromBeta !== newest) return `--from-beta ${fromBeta} is not the newest beta of ${version} (${newest})`;
  const code = changed.filter((p) => !PROMOTION_FREE.some((re) => re.test(p)));
  if (code.length) return `HEAD's code differs from ${newest} (${code.slice(0, 5).join(", ")}${code.length > 5 ? ", ..." : ""}): cut a new beta first`;
  return null;
}

/** The version bump in the four files, pure over their texts. */
export function bumpVersion(files, from, to) {
  const out = { ...files };
  const one = (name, re, rep) => {
    const next = out[name].replace(re, rep);
    if (next === out[name]) throw new Error(`${name}: version ${from} not found`);
    out[name] = next;
  };
  const esc = from.replace(/\./g, "\\.");
  one("package.json", new RegExp(`"version": "${esc}"`), `"version": "${to}"`);
  one("tauri.conf.json", new RegExp(`"version": "${esc}"`), `"version": "${to}"`);
  one("Cargo.toml", new RegExp(`^version = "${esc}"`, "m"), `version = "${to}"`);
  one("Cargo.lock", new RegExp(`(name = "claude-launcher"\\r?\\nversion = )"${esc}"`), `$1"${to}"`);
  return out;
}

/** Moves the `**DONE (next release)**` backlog lines (with their indented sub-lines) to the archive. */
export function archiveDone(known, done, version, date) {
  const lines = known.split(/\r?\n/);
  const kept = [];
  const moved = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // any DONE marker that names the next release ("**DONE (next release)**", "**DONE on Windows (next release)**")
    if (/^- .*\*\*DONE[^*]*\(next release\)/.test(l)) {
      moved.push(l.replace(/\(next release\)/, `(${version})`));
      // the entry's continuation: indented lines, and blank lines that are followed by an indented one
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (/^\s+\S/.test(next)) moved.push(lines[++i]);
        else if (next.trim() === "" && i + 2 < lines.length && /^\s+\S/.test(lines[i + 2])) moved.push(lines[++i]);
        else break;
      }
      continue;
    }
    kept.push(l);
  }
  if (!moved.length) return { known, done, moved: 0 };
  const head = done.indexOf("\n## Released in ");
  const section = `## Released in ${version} (${date})\n\n${moved.join("\n")}\n\n`;
  const nextDone = head === -1 ? `${done.trimEnd()}\n\n${section}` : `${done.slice(0, head + 1)}${section}${done.slice(head + 1)}`;
  return { known: kept.join("\n"), done: nextDone, moved: moved.length };
}

/** B302: where the `## [Unreleased]` section's body starts and ends, or null without one. */
function unreleasedAt(changelog) {
  const m = /^## \[Unreleased\][^\n]*\n/m.exec(changelog);
  if (!m) return null;
  const bodyStart = m.index + m[0].length;
  const next = changelog.indexOf("\n## [", bodyStart);
  return { bodyStart, bodyEnd: next === -1 ? changelog.length : next + 1 };
}

/** B302: the notes written under § Unreleased as the work landed ("" when there are none). */
export function unreleasedNotes(changelog) {
  const u = unreleasedAt(changelog);
  return u ? changelog.slice(u.bodyStart, u.bodyEnd).trim() : "";
}

/** The CHANGELOG section, inserted above the newest one. B302: with a `## [Unreleased]` heading the
 *  section goes right under it and the heading's body is folded away (the notes carry it), so the
 *  heading stays on top, empty, for the next work. */
export function changelogWith(changelog, { version, date, title, previousTag, notes }) {
  const at = changelog.indexOf("\n## [");
  const section = `## [${version}] - ${date} (${title})\n\nRollback: ${previousTag} - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).\n\n${notes.trim()}\n\n`;
  const u = unreleasedAt(changelog);
  if (u) return `${changelog.slice(0, u.bodyStart)}\n${section}${changelog.slice(u.bodyEnd)}`;
  return at === -1 ? `${changelog.trimEnd()}\n\n${section}` : `${changelog.slice(0, at + 1)}${section}${changelog.slice(at + 1)}`;
}

/** B630: a beta's CHANGELOG - its section right under § Unreleased, which keeps its notes. */
export function betaChangelog(changelog, { version, date, title, previousTag, notes }) {
  const section = `## [${version}] - ${date} (beta: ${title})\n\nRollback: ${previousTag} - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).\n\n${notes.trim()}\n\n`;
  const u = unreleasedAt(changelog);
  if (!u) return changelogWith(changelog, { version, date, title: `beta: ${title}`, previousTag, notes });
  return `${changelog.slice(0, u.bodyEnd)}${section}${changelog.slice(u.bodyEnd)}`;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const version = process.argv[2];
  const title = arg("title");
  const notesFile = arg("notes");
  const DRY = process.argv.includes("--dry-run");
  const fail = (m) => {
    console.error(`release:cut: ${m}`);
    process.exit(1);
  };
  if (!isReleaseVersion(version)) fail("usage: pnpm release:cut <x.y.z | x.y.z-rc.N | x.y.z-beta.N> --title \"...\" [--notes <file.md>] [--from-beta <tag>] [--push] [--dry-run]");
  const beta = isBeta(version);
  if (!title) fail("--title is required");
  if (notesFile && !existsSync(notesFile)) fail(`no notes file ${notesFile}`);
  // B302: the notes are § Unreleased unless a file is given; a file beside a filled § Unreleased
  // would drop those notes, so it must say the same thing.
  const changelogText = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const pending = unreleasedNotes(changelogText);
  const notes = notesFile ? readFileSync(notesFile, "utf8") : pending;
  if (!notes.trim()) fail("no notes: CHANGELOG § Unreleased is empty and no --notes file was given");
  if (notesFile && pending && notes.trim() !== pending) fail("CHANGELOG § Unreleased has notes and --notes says something else - fold them into one");
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") fail("not on main");
  if (git("status", "--porcelain", "--untracked-files=no")) fail("the tree has uncommitted changes");
  const head = git("rev-parse", "HEAD");
  // B630: a stable of a version that had betas is promoted from the newest of them
  const fromBeta = arg("from-beta");
  const tags = git("tag", "--list", "v*").split(/\r?\n/).filter(Boolean);
  if (fromBeta && !tags.includes(fromBeta)) fail(`no tag ${fromBeta}`);
  const changed = fromBeta ? git("diff", "--name-only", fromBeta, "HEAD").split(/\r?\n/).filter(Boolean) : [];
  const promotion = promotionProblem({ version, tags, fromBeta, changed });
  if (promotion) fail(promotion);
  const greenPath = join(ROOT, ".release-check-green");
  const green = existsSync(greenPath) ? JSON.parse(readFileSync(greenPath, "utf8")) : null;
  if (!green || green.head !== head || green.dirty) fail(`no green \`pnpm release-check\` for ${head.slice(0, 8)} (last green: ${green ? `${green.head.slice(0, 8)}${green.dirty ? " with a dirty tree" : ""}` : "none"}) - run it first`);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const from = pkg.version;
  const previousTag = `v${from}`;
  const date = new Date().toISOString().slice(0, 10);
  const paths = {
    "package.json": join(ROOT, "package.json"),
    "tauri.conf.json": join(ROOT, "src-tauri", "tauri.conf.json"),
    "Cargo.toml": join(ROOT, "src-tauri", "Cargo.toml"),
    "Cargo.lock": join(ROOT, "src-tauri", "Cargo.lock"),
  };
  const texts = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, readFileSync(p, "utf8")]));
  const bumped = bumpVersion(texts, from, version);
  // B630: a beta's section carries a COPY of § Unreleased (its feed's notes); the notes stay there for
  // the stable, and the backlog's DONE lines move only with the stable
  const changelog = beta ? betaChangelog(changelogText, { version, date, title, previousTag, notes }) : changelogWith(changelogText, { version, date, title, previousTag, notes });
  // B558: the maintainer's backlog is not part of the public repository; without it there is
  // nothing to archive, and the release is cut all the same.
  // KNOWN_ISSUES_DIR: the maintainer's notes live outside this repository (their own one).
  const notesDir = process.env.KNOWN_ISSUES_DIR || ROOT;
  const backlog = [join(notesDir, "KNOWN_ISSUES.md"), join(notesDir, "KNOWN_ISSUES-done.md")];
  const hasBacklog = !beta && backlog.every((p) => existsSync(p));
  const arch = hasBacklog
    ? archiveDone(readFileSync(backlog[0], "utf8"), readFileSync(backlog[1], "utf8"), version, date)
    : { moved: 0, known: null, done: null };
  console.log(`release:cut ${from} -> ${version} (${title}); ${arch.moved} DONE line(s) archived; rollback ${previousTag}`);
  if (DRY) process.exit(0);
  for (const [k, p] of Object.entries(paths)) writeFileSync(p, bumped[k]);
  writeFileSync(join(ROOT, "CHANGELOG.md"), changelog);
  if (hasBacklog) {
    writeFileSync(backlog[0], arch.known);
    writeFileSync(backlog[1], arch.done);
  }
  execFileSync("node", [join(ROOT, "scripts", "release-version-check.mjs")], { cwd: ROOT, stdio: "inherit" });
  const trailer = process.env.RELEASE_TRAILER ?? "";
  git("add", "-A");
  git(
    "commit",
    "-q",
    "-m",
    `${beta ? "Beta" : "Release"} ${version}: ${title}${fromBeta ? `\n\nPromoted from ${fromBeta}: the same code the beta ran.` : ""}\n\nChecked by a green \`pnpm release-check\`${green.full ? " --full" : ""} on ${head.slice(0, 8)}.\n\nRollback: ${previousTag} - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).${trailer ? `\n\n${trailer}` : ""}`,
  );
  git("tag", "-a", `v${version}`, "-m", `v${version}`);
  console.log(`release:cut: committed and tagged v${version}`);
  if (process.argv.includes("--push")) {
    git("push", "-q", "origin", "main");
    git("push", "-q", "origin", `v${version}`);
    console.log("release:cut: pushed main and the tag");
  }
}
