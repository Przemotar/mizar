// s825-fix2 C5 / s827 re-sweep — the two lists that decide whether the launcher answers a slash
// command itself.
//
// s825 (CC 2.1.260): `/cost` and `/compact` were the only two commands the launcher SUBSTITUTED
// with `-p`-era text — neither ever reached Claude Code (zero trace in the transcript) — and
// `/usage` was the one measured to open a full-screen TUI view the rich transcript can never render.
//
// s827 (CC 2.1.263, live Haiku session, re-sweep of the same rows): `/cost` now opens exactly the
// same full-screen view as `/usage` (buffer header `Settings  Status   Config   Usage   Stats`,
// `Total cost: $0.0285`, closed with Esc) and writes NOTHING to the transcript. Forwarding it
// without the full-screen route left the pane spinning `Pollinating… (2m 25s· esc to interrupt)`.

import { describe, it, expect } from "vitest";
import {
  isForwardedToCc,
  isFullScreenTuiCommand,
  FORWARD_TO_CC,
  FULLSCREEN_TUI_COMMANDS,
  CARD_BACKED_TUI_COMMANDS,
  hasLauncherCard,
  fullScreenReduce,
  spinnerArmsTurn,
  FULLSCREEN_OPEN_TIMEOUT_MS,
} from "../slash-fullscreen";

describe("isForwardedToCc", () => {
  it("claims /compact — Claude Code answers it, the launcher never does", () => {
    expect(isForwardedToCc("compact")).toBe(true);
    // The leading slash is accepted so a caller can pass either form.
    expect(isForwardedToCc("/compact")).toBe(true);
  });

  it("no longer short-circuits /cost — it needs the full-screen route (s827)", () => {
    expect(isForwardedToCc("cost")).toBe(false);
  });

  it("leaves the commands the launcher genuinely implements alone", () => {
    for (const name of ["clear", "model", "effort", "status", "resume", "memory", "help"]) {
      expect(isForwardedToCc(name)).toBe(false);
    }
  });

  it("is exactly that one — a second entry is a decision, not a tweak", () => {
    expect([...FORWARD_TO_CC].sort()).toEqual(["compact"]);
  });
});

describe("isFullScreenTuiCommand", () => {
  it("knows /usage and /cost, the two measured on 2.1.263", () => {
    expect(isFullScreenTuiCommand("usage")).toBe(true);
    expect(isFullScreenTuiCommand("/usage")).toBe(true);
    expect(isFullScreenTuiCommand("cost")).toBe(true);
    expect(isFullScreenTuiCommand("/cost")).toBe(true);
  });

  it("does NOT claim the commands that render fine in the rich view", () => {
    // Measured in the s825 sweep: both produce `▸ … — local TUI command` blocks.
    expect(isFullScreenTuiCommand("context")).toBe(false);
    // `/diff` is still a HYPOTHESIS: the s827 attempt to measure it in a real git repo was blocked
    // by Claude Code's workspace-trust prompt, so it stays out of a measured-only list.
    expect(isFullScreenTuiCommand("diff")).toBe(false);
    expect(isFullScreenTuiCommand("compact")).toBe(false);
  });

  it("holds only measured entries", () => {
    // B250 B7: /plugin measured on 2.1.303 (QA case C36) - its own screen, nothing in the transcript.
    expect([...FULLSCREEN_TUI_COMMANDS].sort()).toEqual(["access", "add-dir", "artifacts", "auto-mode-setup", "autocompact", "bug", "chrome", "cost", "ide", "import", "mobile", "passes", "plugin", "plugins", "privacy-settings", "rewind", "sandbox", "tasks", "theme", "usage", "usage-credits", "workflows"]); // B726: /chrome, 2.1.332; B797: /sandbox, /access, 2.1.334
  });
});

// T1778 (owner s847 08:59) — the commands the launcher draws ITSELF. The rule this table carries
// is one sentence of his: a CC-owned interactive screen gets a card, never a note telling him to
// open the raw terminal.
describe("hasLauncherCard", () => {
  it("knows /plugin — the screen the launcher has a card and a capture for", () => {
    expect(hasLauncherCard("plugin")).toBe(true);
    expect(hasLauncherCard("/plugin")).toBe(true);
    // the name Claude Code echoes for the same TUI
    expect(hasLauncherCard("plugins")).toBe(true);
  });

  // T1794 (s847 batch-8): /usage and /cost joined the table - one capture each, one parser, one
  // card. /config was answered by the inspector's Config tab in batch 7 (T1789), which is custom
  // UI too but not a MIRROR of a CC screen, so it is not in this table.
  it("knows /usage and /cost — one screen, one card, two names for it", () => {
    expect(hasLauncherCard("usage")).toBe(true);
    expect(hasLauncherCard("/cost")).toBe(true);
  });

  it("claims nothing it has not built a card for — /permissions, /mcp, /model are next", () => {
    for (const name of ["permissions", "mcp", "model", "context"]) {
      expect(hasLauncherCard(name), name).toBe(false);
    }
  });

  it("a card-backed command never opens the raw terminal, whether or not it is full-screen", () => {
    // RETARGETED from "is never also full-screen": /usage and /cost are BOTH. Full-screen now
    // means only "expect nothing in the transcript, so send it yourself and open no turn"; the
    // terminal-opening it used to imply is gone from `PaneInput`, and its own test pins that.
    // B726: /chrome measured on 2.1.332 (report 2026-11-30-2255): its own dialog, the generic dialog card.
    expect([...CARD_BACKED_TUI_COMMANDS].sort()).toEqual(["access", "add-dir", "artifacts", "auto-mode-setup", "autocompact", "bug", "changelog", "chrome", "cost", "feedback", "ide", "import", "mobile", "notifications", "passes", "plugin", "plugins", "privacy-settings", "release-notes", "rewind", "sandbox", "tasks", "theme", "usage", "usage-credits", "workflows"]);
    for (const name of FULLSCREEN_TUI_COMMANDS) {
      expect(hasLauncherCard(name), `${name} is full-screen and must have a card`).toBe(true);
    }
  });
});

// B250 B7 / B8 (QA run 2026-10-19, CC 2.1.303): /plugin went out as a message, CC's own `Loading…
// (esc to interrupt)` row became a model turn, and the Esc that should have closed the view sent an
// interrupt (three rows of noise). The view's life, from the send to the close.
describe("fullScreenReduce - a full-screen view the launcher sent", () => {
  it("/plugin is full-screen: the composer sends it itself and opens no turn", () => {
    expect(isFullScreenTuiCommand("/plugin")).toBe(true);
    expect(isFullScreenTuiCommand("plugins")).toBe(true);
  });

  it("is opening after the send, and CC's own loading spinner arms no turn then", () => {
    const v = fullScreenReduce(null, { kind: "sent", name: "/plugin", at: 1000 });
    expect(v).toEqual({ name: "plugin", phase: "opening", since: 1000 });
    expect(spinnerArmsTurn(v)).toBe(false);
    expect(spinnerArmsTurn(null)).toBe(true);
  });

  it("is open once its card is up, and over once the card is gone", () => {
    let v = fullScreenReduce(null, { kind: "sent", name: "plugin", at: 0 });
    v = fullScreenReduce(v, { kind: "card", up: false, at: 10 });
    expect(v?.phase, "no card yet: still opening").toBe("opening");
    v = fullScreenReduce(v, { kind: "card", up: true, at: 20 });
    expect(v?.phase).toBe("open");
    expect(spinnerArmsTurn(v)).toBe(false);
    expect(fullScreenReduce(v, { kind: "card", up: false, at: 30 })).toBeNull();
  });

  it("Esc ends it - the pane sends CC's own Esc, never an interrupt", () => {
    const v = fullScreenReduce(null, { kind: "sent", name: "usage", at: 0 });
    expect(fullScreenReduce(v, { kind: "esc" })).toBeNull();
  });

  it("stops waiting for a card that never came", () => {
    const v = fullScreenReduce(null, { kind: "sent", name: "plugin", at: 0 });
    expect(fullScreenReduce(v, { kind: "tick", at: FULLSCREEN_OPEN_TIMEOUT_MS - 1 })).toBe(v);
    expect(fullScreenReduce(v, { kind: "tick", at: FULLSCREEN_OPEN_TIMEOUT_MS })).toBeNull();
    const open = fullScreenReduce(v, { kind: "card", up: true, at: 5 });
    expect(fullScreenReduce(open, { kind: "tick", at: 10 * FULLSCREEN_OPEN_TIMEOUT_MS }), "an open view has no timeout").toBe(open);
  });
});
