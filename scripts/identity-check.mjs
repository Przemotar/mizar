#!/usr/bin/env node
// s839 — the PORTABILITY gate (publish-readiness item 5).
//
// `export-check.mjs` decides WHICH files ship. This decides what may be INSIDE them. The launcher
// grew up inside one private monorepo, so its source carried that monorepo's vocabulary: the names
// of the owner's agents, the owner's home directory, and Polish comments written for an audience of
// one. None of it is secret; all of it is noise to a stranger, and a repo that says `alpha` in 88
// files is not a portable tool, it is a personal tree with the serial numbers left on.
//
// WHAT IT SCANS. Exactly the paths `PUBLISH-WHITELIST.md` allows — the published tree, nothing else.
// A file that is deferred (does not ship) is not this gate's business: the owner's own
// `agents-config.yaml` may stay as Polish and as personal as he likes.
//
// WHAT IT REFUSES.
//   * identity tokens — the names of agents and repositories private to the author's setup;
//   * owner paths — a real home directory in a fixture is both a leak and an unrunnable test;
//   * Polish — any Cyrillic-free Latin word carrying a Polish diacritic. Not a language preference:
//     the published source is read by people who do not speak it, and half-Polish sentences in
//     comments are the single most common defect this pass found.
//
// WHAT IT DELIBERATELY ALLOWS, so that nobody reads the silence as an oversight:
//   * the bundle identifiers (`com.ptarkowski.mizar` since B590, `com.ptarkowski.coorbit` since B279, and the one
//     before it, which the start-up migration names): lowercase, so the case-sensitive owner rule
//     never matches them and they need no `allow` entry (an `allow` skips the WHOLE line, so one
//     for the identifier would also let the owner's name or path through beside it); and
//     `authors = ["Przemek Tarkowski"]` — the copyright line. Attribution is not a leak; a published tool is SUPPOSED to
//     name its author. Removing them would be the actual defect.
//   * `Fable` — a Claude model name (`claude-fable-5[1m]`, "Fable 5.1"), public product vocabulary
//     in the same class as Opus and Sonnet. The model picker and the transcript parser match on it;
//     renaming it would break the feature, not depersonalise the repo.
//
// `--self-test` plants a positive (gate item 11): a gate that cannot fail manufactures confidence.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseWhitelist, globToRegExp, listPaths } from "./export-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WHITELIST = join(ROOT, "PUBLISH-WHITELIST.md");

/** Where the scanned list came from — printed, because a silent fallback is an unverified gate. */
let PATH_SOURCE = "unknown";

/**
 * One rule per class of leak. `allow` lines are the exceptions argued for in the header — each one
 * is a decision, so it carries its reason here rather than being quietly folded into the pattern.
 */
export const RULES = [
  {
    name: "identity",
    why: "an agent or repository name private to the author's own setup",
    // B555: `gamma\b` never matched `gamma2` (a digit is a word character), so a test path with
    // that folder name shipped; the name now matches with any suffix.
    re: /\b(alpha|beta|[Jj]arvis\w*|delta|delta|epsilon)\b/g,
    allow: [],
  },
  {
    name: "owner-path",
    why: "a real home directory — a leak, and an unrunnable path for everyone else",
    // T1856 row 1: any run of `/` or `\` between the segments, so the Windows forms are caught too -
    // a raw `C:\Users\<name>` and the doubled backslashes a string literal carries. The slash-only
    // pattern let five files through (test fixtures' Desktop paths, an installed-exe test path).
    re: /([\\/]+Users[\\/]+jdoe|Przemys[lł]aw|Tarkowski)/g,
    allow: [
      // Attribution, not a leak: the author line. (The bundle identifiers are lowercase and never
      // match this rule; see the header.)
      /authors\s*=\s*\["Przemek Tarkowski"\]/,
      // s841 (D-399): the MIT copyright line. A licence names its holder or it grants nothing -
      // this is the same class as the author line above, matched exactly so nothing else rides in.
      /^Copyright \(c\) 20\d\d Przemek Tarkowski$/,
    ],
  },
  {
    // s842 — the class the gate had no rule for, and it shipped: the owner's real gmail address sat
    // in an e2e mock (`e2e/state-shots-s829.mjs`) through every green run, because an owner PATH is
    // not an owner ADDRESS and nothing else looked. A real address in a fixture is the same defect
    // as a real home directory: a leak, and a value nobody else can reproduce. It is described here
    // rather than quoted: a gate that has to carry the leak verbatim to explain it is still a file
    // with the address in it (s842 — this comment WAS the last occurrence in the tree).
    name: "email",
    why: "a real e-mail address — test data belongs on a reserved domain nobody can receive mail at",
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    allow: [
      // RFC 2606 reserved domains: example.com/net/org and the .example/.test/.invalid TLDs.
      /@(?:[A-Za-z0-9-]+\.)*example\.(?:com|net|org)\b/,
      /@[A-Za-z0-9.-]+\.(?:example|test|invalid|localhost)\b/,
      // The one real address the repo is SUPPOSED to carry: the commit co-author line, which is a
      // no-reply mailbox belonging to the model vendor, not to a person.
      /noreply@anthropic\.com/,
      // Not an address at all: the retina asset convention (`icons/128x128@2x.png`) is
      // `<name>@<scale>x.<ext>`, which is address-SHAPED. Matched narrowly so a real address ending
      // in an image extension is impossible to smuggle through it.
      /@[0-9]+x\.(?:png|jpg|jpeg|webp|gif|svg|icns)\b/,
    ],
    // B144: git remotes, not addresses - the forms the Add project field parses. Unlike `allow`
    // (which passes the whole line), these SPANS are cut out of the line before the address regex
    // runs, so a real address on the same line is still caught (B144 review). The scp form
    // `git@<host>:` is the ssh user `git` on one of three code hosts, not preceded by a name
    // character (so `john.git@gitlab.com:` is not it); in a URL only the user `git` or the
    // `x-access-token` token user is a remote, never a person's name.
    allowSpans: [
      /(?<![\w.+-])git@(?:github\.com|gitlab\.com|bitbucket\.org):/g,
      /(?<![\w.+-])(?:ssh|https?|git\+ssh):\/\/(?:git|x-access-token(?::[^\s/@]*)?)@(?:www\.)?github\.com\b/g,
    ],
  },
  {
    name: "polish",
    why: "Polish text in source published for readers who do not speak it",
    re: /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g,
    // The one exception is a NAME, not prose: the MIT copyright holder (s841, D-399).
    allow: [/^Copyright \(c\) 20\d\d Przemek Tarkowski$/],
  },
  {
    // The diacritic rule above has a blind spot that was not theoretical: `Kopiuj` and `Anuluj`
    // shipped as BUTTON LABELS to every user of every build, and the repo's own language test —
    // which matches `[ąćęłńóśźż]` and nothing else — was green over them for months. Half of written
    // Polish carries no accent at all, so a diacritic class is a gate that checks half the door.
    //
    // A word list, not a language model: every entry below is a Polish word that is not also an
    // English word, an identifier fragment or a library name. `jest` is the obvious omission — it is
    // Polish for "is" AND the name of a test framework, and a gate that cries about Jest gets muted.
    name: "polish-word",
    why: "a diacritic-free Polish word — the half of Polish a diacritic class cannot see",
    re: new RegExp(
      "\\b(" +
        [
          // UI verbs and nouns: the class that actually reached the screen.
          "anuluj", "kopiuj", "zamknij", "otworz", "ustawienia", "wyczysc", "przeladuj",
          "odswiez", "zuzycie", "pokaz", "ukryj", "wznow", "zapisz", "usun", "szukaj",
          "wybierz", "wpisz", "wklej", "uruchom", "zatrzymaj", "odrzuc",
          // Prose connectives: the shape that hides inside a half-English comment.
          "gdy", "jesli", "zeby", "wiec", "ktory", "ktora", "ktore", "ktorego", "juz",
          "tylko", "brak", "dziala", "musi", "moze", "bylo", "bedzie", "wtedy", "teraz",
          "przez", "dla", "bez", "wszystko", "sesja", "sesji", "sesje", "blad", "plik",
          "pliki", "uzytkownik", "komentarz", "polsku", "czyli", "zawsze", "nigdy",
          // Added after the StreamView/Messages pass: four Polish fragments in those two files
          // survived the list above, which is the standing lesson — a word list is a floor that
          // grows when something gets past it, never a proof that a file is clean.
          "lub", "jako", "nie", "albo", "oraz", "tego", "tym", "aby", "mozna", "trzeba",
          "kazdy", "wszystkie", "wlasnie", "dlatego", "poniewaz", "zamiast",
          // s839: a Polish question and a Polish option label (`"Od czego zaczynamy?"`, `"(Zalecane)"`) sat in
          // tests/fixtures/transcript-shapes.jsonl — a scanned, non-exempt file — and every rule
          // above stayed silent on them. The list grows where something got past it.
          "czego", "czym", "zaczynamy", "zalecane", "kierunku", "kolejne",
          // B264 O18: a palette comment ("RUNDA 3 ... ev wbroadcast"), its console line ("config
          // zmiany widoczne natychmiast") and a message-block comment ("na wierzchu") passed every
          // word above. Words that are not English, not identifiers and not library names.
          "runda", "zmiany", "widoczne", "natychmiast", "wierzchu", "notowane", "otwiera",
          "zachowaniem", "pozwala", "kiedy", "chcesz", "ale", "dodajemy", "rozjechane", "okno",
          "nowe", "mozliwosci", "segmenty",
          // B335: index.html's theme bootstrap said "Respektuje localStorage" past every word above.
          "respektuje",
          // `jak` ("how") is left out: the backlog quotes the owner's words with it and a test names
          // it as typed operator input (`/Jak`), so it would cry over deliberate quotes.
        ].join("|") +
        ")\\b",
      "gi",
    ),
    allow: [],
  },
  {
    // B335: index.html shipped `<html lang="pl">` for an English UI, so VoiceOver read every label
    // with a Polish voice; no word rule sees an attribute value.
    name: "html-lang",
    why: "the page language must be the UI's language (en)",
    re: /<html\b[^>]*\blang="(?!en(?:-[A-Za-z]+)?")[^"]*"/gi,
    allow: [],
  },
];

/**
 * B555: the names of the maintainer's other agents and projects are private, so they cannot be
 * written into this (shipped) file. They live beside the repo in `../.launcher-roster`, one regex
 * per line, `#` comments; absent on any other machine, where the rule simply does not exist.
 * `../.launcher-denylist` (the commit hook's list) is not reused: the hook also guards the
 * maintainer's backlog, which names those agents on purpose and never ships.
 */
export function rosterRule(text) {
  const pats = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (!pats.length) return null;
  return {
    name: "private-roster",
    why: "a name from the maintainer's private roster (../.launcher-roster)",
    re: new RegExp(`\\b(${pats.join("|")})\\b`, "gi"),
    allow: [],
  };
}
{
  let roster = null;
  try {
    // LAUNCHER_ROSTER: the export scores a tree in a temp folder, whose parent has no roster.
    const file = process.env.LAUNCHER_ROSTER || join(ROOT, "..", ".launcher-roster");
    roster = rosterRule(readFileSync(file, "utf8"));
  } catch {
    // no roster on this machine
  }
  if (roster) RULES.push(roster);
}

/**
 * Verbatim captures whose BYTES are the test data: PTY screen recordings, checked in unedited from
 * live sessions so that a Claude Code release which moves the screen shape turns the corpus red.
 * Editing one to satisfy a grep does not depersonalise it — it makes a file that claims to be a
 * real capture into a fabrication, and shifts the column positions the parsers are asserted on.
 *
 * They used to be exempt here. O14 (2026-10-06) closed the last leak: the six captures that still
 * held the owner's own words were anonymised LINE FOR LINE, at the same width (the header of each
 * says so), so every glyph, indent, column and wrap point the parsers read is still the capture's.
 * A shape Claude Code no longer draws (the 2.1.274 quote bar) cannot be re-captured, so that was the
 * honest way to keep it. Both fixture folders now pass the same gate as the rest of the tree. An
 * exemption is a deferral with a reason, never a silencing.
 */
const VERBATIM_CAPTURES = [
  // s841 point 5 (D-398 A): `tests/fixtures/pty-buffers/**` is NO LONGER exempt. The 12 captures
  // of the owner's own sessions were quarantined to `_to_delete/2026-09-15-launcher-pty-corpus-s841/`
  // and replaced with six neutral ones recorded on a throwaway Haiku session, so the corpus now
  // passes the same gate as the rest of the tree instead of being excused from it.
  // O14 (2026-10-06): `src/lib/tui-fixtures/**` and `src-tauri/tests/fixtures/pty-screens/**` are
  // no longer exempt either.
  // Localisation assets: a file of Polish search aliases is SUPPOSED to be Polish. It is opt-in
  // data the operator pastes into their own settings, never source and never rendered chrome.
  "docs/command-aliases.*.json",
].map(globToRegExp);

/** Binary and lockfile paths nobody reads and nothing leaks through. */
const SKIP = [
  "pnpm-lock.yaml",
  "**/*.png",
  "**/*.jpg",
  "**/*.jpeg",
  "**/*.gif",
  "**/*.ico",
  "**/*.icns",
  "**/*.webp",
  "**/*.woff",
  "**/*.woff2",
  "**/*.ttf",
  "**/*.pdf",
  // B291: the demo video (docs/launch/demo/) - compressed frames whose bytes match the Polish
  // letters by chance, like the binaries below
  "**/*.mp4",
  "**/*.webm",
  // Vendored Windows binaries (the ConPTY redistributable): machine code, not text anyone reads -
  // byte runs in it match the Polish-letter class by chance.
  "**/*.dll",
  "**/*.exe",
  "scripts/identity-check.mjs", // this file names every token it forbids
  // A Polish detector whose planted positive is not Polish proves nothing (gate item 11).
  "src/__tests__/ui-english-only.test.ts",
].map(globToRegExp);

function shippedPaths() {
  // `listPaths()` is git when there is a git tree and a `.gitignore`-aware walk when there is not,
  // so a tarball download of the export scans the same list instead of dying on an execFileSync
  // throw (the README already promised the suite does not need a git repository).
  const { paths: tracked, source } = listPaths();
  PATH_SOURCE = source;
  const { allow, defer } = parseWhitelist(readFileSync(WHITELIST, "utf8"));
  const allowRe = allow.map((a) => globToRegExp(a.glob));
  const deferRe = defer.map((d) => globToRegExp(d.glob));
  return tracked.filter(
    (p) =>
      !deferRe.some((re) => re.test(p)) &&
      allowRe.some((re) => re.test(p)) &&
      !SKIP.some((re) => re.test(p)),
  );
}

/**
 * Per-line escape hatch: `identity-check: allow <rule>` on the offending line or the one above it.
 * A blanket file exemption hides everything else in that file for ever; a line marker is a decision
 * the next reader sees in place, next to the reason its author had to write beside it.
 */
function markerAllows(rule, lines, i) {
  // Up to three lines above, because the reason usually needs a sentence and a one-line comment
  // that has to fit both the marker and the argument says neither well.
  for (let j = i; j >= Math.max(0, i - 3); j--) {
    const m = /identity-check:\s*allow\s+([a-z-]+(?:\s*,\s*[a-z-]+)*)/.exec(lines[j]);
    if (m && m[1].split(",").some((r) => r.trim() === rule)) return true;
  }
  return false;
}

/** Every rule violation in one file's text, as `{rule, line, col, text}`. */
export function scanText(path, text) {
  const hits = [];
  const isCapture = VERBATIM_CAPTURES.some((re) => re.test(path));
  const lines = text.split("\n");
  for (const rule of RULES) {
    if (isCapture) continue;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (rule.allow.some((re) => re.test(line))) continue;
      if (markerAllows(rule.name, lines, i)) continue;
      const scanned = (rule.allowSpans ?? []).reduce((l, re) => l.replace(re, " "), line);
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(scanned)) !== null) {
        hits.push({ rule: rule.name, why: rule.why, line: i + 1, match: m[0], text: line.trim().slice(0, 140) });
        break; // one hit per line per rule: the point is the line, not the occurrence count
      }
    }
  }
  return hits;
}

function run() {
  const paths = shippedPaths();
  const byFile = new Map();
  let total = 0;
  for (const p of paths) {
    let text;
    try {
      text = readFileSync(join(ROOT, p), "utf8");
    } catch {
      continue; // unreadable as UTF-8 = not a text file we can leak prose through
    }
    const hits = scanText(p, text);
    if (hits.length) {
      byFile.set(p, hits);
      total += hits.length;
    }
  }
  console.log(`identity-check: scanned ${paths.length} shipped path(s) (paths from ${PATH_SOURCE})`);
  for (const [p, hits] of byFile) {
    for (const h of hits) {
      console.log(`  ${h.rule.toUpperCase().padEnd(10)} ${p}:${h.line}  [${h.match}] ${h.text}`);
    }
  }
  if (total === 0) {
    console.log("✓ identity-check: no identity token, owner path or Polish text in the published tree");
    return 0;
  }
  const rules = [...new Set([...byFile.values()].flat().map((h) => `${h.rule} (${h.why})`))];
  // B32: `--max-hits N` holds the owner's pre-publication rule ("the identity hits may not grow")
  // instead of failing on the known debt `docs/MIGRATION-STATE.md` tracks: at or under the ceiling
  // passes and says so, over it fails. The publication gate itself runs WITHOUT the flag.
  const ceilingArg = process.argv.indexOf("--max-hits");
  const ceiling = ceilingArg >= 0 ? Number(process.argv[ceilingArg + 1]) : null;
  if (ceiling !== null && Number.isFinite(ceiling) && total <= ceiling) {
    console.log(
      `✓ identity-check: ${total} hit(s) in ${byFile.size} file(s), at or under the ceiling of ${ceiling} ` +
        "(known pre-publication debt, docs/MIGRATION-STATE.md) - not publishable yet, but not growing",
    );
    return 0;
  }
  if (ceiling !== null) console.log(`✗ identity-check: ${total} hit(s) is OVER the ceiling of ${ceiling} - new identity debt`);
  console.log(`✗ identity-check: ${total} hit(s) in ${byFile.size} file(s) — ${rules.join("; ")}`);
  console.log(
    "  Fix the source. If a hit is a deliberate exception (attribution, a public product name, a " +
      "verbatim capture), add it to RULES[].allow or VERBATIM_CAPTURES in this file WITH its reason.",
  );
  return 1;
}

function selfTest() {
  const planted = [
    { path: "src/planted.ts", text: 'const owner = "alpha";', rule: "identity" },
    { path: "src/planted.ts", text: String.raw`const cwd = "C:\Bare\gamma2";`, rule: "identity" },
    { path: "src/planted.ts", text: 'const home = "/Users/jdoe/gamma";', rule: "owner-path" },
    // T1856 row 1: the Windows forms - escaped inside a string literal, and raw.
    { path: "src/planted.ts", text: String.raw`const p = "C:\\Users\\jdoe\\Desktop\\report.pdf";`, rule: "owner-path" },
    { path: "src-tauri/src/planted.rs", text: String.raw`const P: &str = r"C:\Users\jdoe\AppData";`, rule: "owner-path" },
    // B279 review: a bundle identifier on a line never carries the owner's path or name past the gate.
    { path: "src-tauri/src/planted.rs", text: String.raw`const P: &str = r"C:\Users\jdoe\AppData\Local\com.ptarkowski.coorbit";`, rule: "owner-path" },
    { path: "src/planted.ts", text: "// com.tarkowski.claude-launcher, by Przemek Tarkowski", rule: "owner-path" },
    { path: "src/planted.ts", text: "// to jest komentarz po polsku, żeby gate zapłakał", rule: "polish" },
    // The diacritic-free half: this is the exact shape that shipped `Kopiuj` and `Anuluj` to users.
    { path: "src/planted.tsx", text: '<button>Anuluj</button>', rule: "polish-word" },
    { path: "index.html", text: '<html lang="pl">', rule: "html-lang" },
    // s842: the shape that actually shipped — a real address inside an e2e mock's fake account.
    { path: "e2e/planted.mjs", text: 'claude_account: () => ({ email: "someone@gmail.com" })', rule: "email" },
    // B144 review: a git remote on the line must not carry a real address past the gate with it.
    { path: "src/planted.ts", text: 'const r = ["git@github.com:acme/alpha.git", "real.person@gmail.com"];', rule: "email" },
    { path: "src/planted.ts", text: "// contact john.git@gitlab.com: hi", rule: "email" },
    { path: "src/planted.ts", text: 'const u = "https://real.person@github.com/x";', rule: "email" },
    { path: "src/planted.ts", text: 'const u = "ssh://git@github.com/acme/alpha.git"; // ask real.person@gmail.com', rule: "email" },
  ];
  let ok = true;
  for (const p of planted) {
    const caught = scanText(p.path, p.text).some((h) => h.rule === p.rule);
    console.log(`self-test: planted ${p.rule.padEnd(10)} caught → ${caught ? "YES" : "NO"}`);
    ok &&= caught;
  }
  // A negative control for the negative control: the allowed exceptions must NOT fire, or the gate
  // is merely loud rather than correct.
  const attribution = [
    ...scanText("src-tauri/tauri.conf.json", '"identifier": "com.ptarkowski.mizar"'),
    ...scanText("src-tauri/src/identifier_migration.rs", 'const OLD_IDENTIFIER: &str = "com.tarkowski.claude-launcher";'),
  ];
  const model = scanText("src/lib/models.ts", 'display: "Fable 5.1"');
  // B144: git remotes are not addresses - the forms the Add project field parses stay quiet.
  const remotes = scanText(
    "src/x.ts",
    '"git@github.com:acme/alpha.git", "ssh://git@github.com:22/acme/alpha", "https://x-access-token:abc@github.com/acme/alpha.git", "git@bitbucket.org:acme/alpha.git"',
  );
  const reserved = scanText(
    "e2e/x.mjs",
    'email: "operator@example.com"\nCo-Authored-By: Claude <noreply@anthropic.com>',
  );
  // s842: this control used to name `tests/fixtures/pty-buffers/latest.txt`, a path s841 REMOVED
  // from VERBATIM_CAPTURES — so the control asserted an exemption that no longer exists and the
  // self-test (CI's second step) exited 1 on a correct tree. It now names a path that IS still
  // exempt, and the retired exemption gets its own positive below: a removed exemption must be
  // proven removed, not silently forgotten.
  // O14 (2026-10-06): the fixture folders lost their exemption too, so the "still exempt" control
  // is the one exemption left - the opt-in localisation file - and both folders get a positive.
  const capture = scanText("docs/command-aliases.pl.json", "zapisuję plik");
  const retiredFixtures = [
    scanText("src-tauri/tests/fixtures/pty-screens/trust-dialog-2.1.270.txt", "zapisuję plik"),
    scanText("src/lib/tui-fixtures/auq-menu.txt", "zapisuję plik"),
  ];
  const retired = scanText("tests/fixtures/pty-buffers/latest.txt", "zapisuję plik");
  const marked = scanText(
    "src/x.ts",
    "// identity-check: allow polish, polish-word — matches operator input, not UI text\nif (/nie działa/.test(t)) {}",
  );
  console.log(`self-test: allowed bundle identifier stays quiet → ${attribution.length === 0 ? "YES" : "NO"}`);
  console.log(`self-test: allowed model name stays quiet       → ${model.length === 0 ? "YES" : "NO"}`);
  console.log(`self-test: reserved-domain + no-reply addresses stay quiet → ${reserved.length === 0 ? "YES" : "NO"}`);
  console.log(`self-test: git remote forms stay quiet         → ${remotes.length === 0 ? "YES" : "NO"}`);
  console.log(`self-test: the localisation file stays quiet    → ${capture.length === 0 ? "YES" : "NO"}`);
  console.log(`self-test: retired fixture exemptions are gone → ${retiredFixtures.every((r) => r.length > 0) ? "YES" : "NO"}`);
  console.log(`self-test: retired pty-buffers exemption is gone → ${retired.length > 0 ? "YES" : "NO"}`);
  console.log(`self-test: line marker silences just that line  → ${marked.length === 0 ? "YES" : "NO"}`);
  // B555: the roster rule is built from a private file, so its positive is planted from a fake one.
  const fakeRoster = rosterRule("# a comment\nmock-agent\n\nother-agent\n");
  fakeRoster.re.lastIndex = 0;
  const rosterCaught = fakeRoster.re.test("// see the Mock-Agent pane") && rosterRule("# only a comment\n") === null;
  console.log(`self-test: a roster name is caught, an empty roster adds no rule → ${rosterCaught ? "YES" : "NO"}`);
  ok &&= rosterCaught;
  ok &&=
    attribution.length === 0 &&
    model.length === 0 &&
    reserved.length === 0 &&
    remotes.length === 0 &&
    capture.length === 0 &&
    retired.length > 0 &&
    retiredFixtures.every((r) => r.length > 0) &&
    marked.length === 0;
  if (ok) {
    console.log("✓ identity-check self-test: the gate fires on every planted positive and on nothing allowed");
    return 0;
  }
  console.log("✗ identity-check self-test: the gate did NOT behave — it cannot be trusted when it is silent");
  return 1;
}

process.exit(process.argv.includes("--self-test") ? selfTest() : run());
