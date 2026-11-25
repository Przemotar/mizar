// T569 #14 session 226: active slash-token detection (mid-message autocomplete trigger).
import { describe, it, expect } from "vitest";
import { activeSlashToken, parseLocalCommandRow } from "../slash-token";

describe("activeSlashToken", () => {
  it("start-only case still works (non-regression)", () => {
    expect(activeSlashToken("/session-end", 12)).toEqual({ filter: "session-end", start: 0 });
  });

  it("lone slash → empty filter, shows all", () => {
    expect(activeSlashToken("/", 1)).toEqual({ filter: "", start: 0 });
  });

  it("THE FIX: slash mid-message (after a space) triggers", () => {
    // "hello /se" caret at end → token "se" starting at index 6
    expect(activeSlashToken("hello /se", 9)).toEqual({ filter: "se", start: 6 });
  });

  it("caret inside a mid-message token", () => {
    // "a /foo b", caret right after "/foo" (index 6)
    expect(activeSlashToken("a /foo b", 6)).toEqual({ filter: "foo", start: 2 });
  });

  it("lowercases the filter", () => {
    expect(activeSlashToken("/Session", 8)).toEqual({ filter: "session", start: 0 });
  });

  it("no slash → null", () => {
    expect(activeSlashToken("just a message", 14)).toBeNull();
  });

  it("slash mid-WORD (no word boundary) → null (not a command)", () => {
    expect(activeSlashToken("path/to/file", 12)).toBeNull();
  });

  it("caret after a completed command + space → null (popover closes)", () => {
    // "hello /se foo" caret at end: nearest preceding char is whitespace → no active token
    expect(activeSlashToken("hello /se foo", 13)).toBeNull();
  });

  it("clamps out-of-range cursor", () => {
    expect(activeSlashToken("/abc", 999)).toEqual({ filter: "abc", start: 0 });
    expect(activeSlashToken("/abc", -5)).toBeNull();
  });
});

// Merged from the duplicate flat copy (s702, #30). These cover DIFFERENT exports of the same module
// — the transcript-side parsers — and they are pinned against the REAL shapes captured from a live
// session (s698 #16), not fixtures written from memory. Deleting the file to resolve the duplicate
// would have thrown away the only tests of these two functions.
import { parseLocalCommandName, parseLocalCommandStdout, stripAnsi, stripOrphanSgr } from "../slash-token";

const ESC = String.fromCharCode(27);

describe("parseLocalCommandName — the real transcript shape (s698 #16)", () => {
  it("extracts the command from a local_command entry", () => {
    const real = [
      "<command-name>/context</command-name>",
      "            <command-message>context</command-message>",
      "            <command-args></command-args>",
    ].join("\n");
    expect(parseLocalCommandName(real)).toBe("/context");
  });
  it("returns null on non-command content", () => {
    expect(parseLocalCommandName("plain text")).toBeNull();
  });
});

describe("parseLocalCommandStdout — render the real output (s698 #16b)", () => {
  it("extracts and ANSI-strips the real /context stdout", () => {
    const real =
      "<local-command-stdout> " +
      ESC +
      "[1mContext Usage" +
      ESC +
      "[22m\n" +
      ESC +
      "[38;2;136;136;136m# " +
      ESC +
      "[39m  Haiku 4.5</local-command-stdout>";
    const out = parseLocalCommandStdout(real);
    expect(out).toContain("Context Usage");
    expect(out).toContain("Haiku 4.5");
    expect(out).not.toContain(ESC);
  });
  it("returns null for a command-name entry", () => {
    expect(parseLocalCommandStdout("<command-name>/context</command-name>")).toBeNull();
  });
  it("stripAnsi removes truecolor CSI sequences", () => {
    expect(stripAnsi(ESC + "[38;2;1;2;3mX" + ESC + "[39m")).toBe("X");
  });

  // s829 (#16 C) — the ESC-less variant the owner measured on Windows (CC 2.1.263): `/cost` and
  // `/context` output reached the block with bare `[2m` … `[39m` rendered as TEXT, because
  // `stripAnsi` can only recognise a CSI sequence that still has its 0x1B byte.
  //
  // The parameter lists below are the REAL vocabulary CC emits for a local command, captured live
  // on 2026-09-12 from CC 2.1.269 under a PTY on macOS (200x50): `1 2 3 22 23 36 39 49` plus the
  // truecolor `38;2;r;g;b` / `48;2;r;g;b` forms. `[2m` — the dim code the report named — is in it.
  it("strips SGR codes whose ESC byte was lost upstream (the s827 Windows symptom)", () => {
    const leaked =
      "<local-command-stdout>[1mContext Usage[22m\n" +
      "[38;2;136;136;136m# [39m  Haiku 4.5 · [2m8k/200k tokens (4%)[22m</local-command-stdout>";
    const out = parseLocalCommandStdout(leaked);
    expect(out).toContain("Context Usage");
    expect(out).toContain("Haiku 4.5");
    expect(out).toContain("8k/200k tokens (4%)");
    // Nothing that looks like a colour code survives into what the reader sees.
    expect(out).not.toMatch(/\[\d{1,3}(?:[;:]\d{1,3})*m/);
  });

  it("the orphan-SGR strip is scoped to codes, not to every bracket", () => {
    expect(stripOrphanSgr("keep [this] and [a1m] and step[1]")).toBe("keep [this] and [a1m] and step[1]");
    expect(stripOrphanSgr("dim[2mtext[22m")).toBe("dimtext");
  });
});

// B250 B8 (QA run 2026-10-19, CC 2.1.303): closing /plugin with nothing to report writes the stdout
// `(no content)`, which the pane drew as a `> (no content)` row between interrupt notices.
describe("B250 B8 - `(no content)` is CC's placeholder, not an answer", () => {
  it("parseLocalCommandStdout returns null for it", () => {
    expect(parseLocalCommandStdout("<local-command-stdout>(no content)</local-command-stdout>")).toBeNull();
    expect(parseLocalCommandStdout("<local-command-stdout>Set model to Haiku</local-command-stdout>")).toBe("Set model to Haiku");
  });

  it("a stdout row carrying it renders as nothing", () => {
    expect(parseLocalCommandRow("<local-command-stdout>(no content)</local-command-stdout>")).toEqual({ kind: "stdout", text: "" });
  });
});
