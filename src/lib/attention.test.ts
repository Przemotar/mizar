import { describe, it, expect } from "vitest";
import { crossedQuotaThreshold, deriveAttention, shouldNotify, windowTitle, toastText, DESKTOP_THROTTLE_MS, QUOTA_WARN_PCT, type NotifyContext } from "./attention";

const base: NotifyContext = {
  event: "turn_done",
  settings: { soundPolicy: "always", desktop: true, muted: false },
  windowFocused: true,
  paneActive: true,
  paneMuted: false,
  lastDesktopTs: 0,
  now: 100_000,
};

describe("deriveAttention", () => {
  it("an open TUI menu outranks everything: needs_decision even while 'busy'", () => {
    expect(deriveAttention("busy", true)).toBe("needs_decision");
    expect(deriveAttention("ready", true)).toBe("needs_decision");
  });
  it("maps the 3-state pane model", () => {
    expect(deriveAttention("busy", false)).toBe("working");
    expect(deriveAttention("ready", false)).toBe("waiting_input");
    expect(deriveAttention("idle", false)).toBe("idle");
    expect(deriveAttention("spawning", false)).toBe("idle");
  });
});

describe("shouldNotify — sound policy (owner: always by default, switchable to 'only when not looking')", () => {
  it("'always' plays even when the operator is looking at the pane", () => {
    expect(shouldNotify(base).sound).toBe(true);
  });
  it("'unattended' is silent while looking, plays when the window is unfocused OR the pane is not active", () => {
    const u = { ...base, settings: { soundPolicy: "unattended" as const, desktop: true, muted: false } };
    expect(shouldNotify(u).sound).toBe(false);
    expect(shouldNotify({ ...u, windowFocused: false }).sound).toBe(true);
    expect(shouldNotify({ ...u, paneActive: false }).sound).toBe(true);
  });
  it("'off' never plays", () => {
    expect(shouldNotify({ ...base, settings: { soundPolicy: "off", desktop: true, muted: false }, windowFocused: false }).sound).toBe(false);
  });
  it("per-pane mute silences both outputs", () => {
    const v = shouldNotify({ ...base, paneMuted: true, windowFocused: false });
    expect(v).toEqual({ sound: false, desktop: false });
  });
});

describe("shouldNotify — desktop (toast + taskbar flash)", () => {
  it("fires only when the window is unfocused (minimized counts as unfocused)", () => {
    expect(shouldNotify(base).desktop).toBe(false);
    expect(shouldNotify({ ...base, windowFocused: false }).desktop).toBe(true);
  });
  it("an inactive pane in a FOCUSED window is not a desktop event (the chip + dot cover it)", () => {
    expect(shouldNotify({ ...base, paneActive: false }).desktop).toBe(false);
  });
  it("is throttled per pane", () => {
    const recent = { ...base, windowFocused: false, lastDesktopTs: base.now - DESKTOP_THROTTLE_MS + 1 };
    expect(shouldNotify(recent).desktop).toBe(false);
    expect(shouldNotify({ ...recent, lastDesktopTs: base.now - DESKTOP_THROTTLE_MS }).desktop).toBe(true);
  });
  it("respects the desktop switch", () => {
    expect(shouldNotify({ ...base, windowFocused: false, settings: { soundPolicy: "always", desktop: false, muted: false } }).desktop).toBe(false);
  });
});

describe("windowTitle / toastText", () => {
  it("prefixes the count only when someone waits", () => {
    expect(windowTitle("Mizar", 0)).toBe("Mizar");
    expect(windowTitle("Mizar", 2)).toBe("● 2 · Mizar");
  });
  // B433 (the maintainer's pick 2026-11-02): title "<project> asks" / what happened, the session as subtitle.
  it("titles the toast with the project and what happened, the session under it", () => {
    const s = { project: "beta", session: "release notes" };
    expect(toastText("decision", s)).toEqual({
      title: "beta asks",
      sub: "release notes",
      body: "Waiting for your answer (a question or a tool permission)",
    });
    expect(toastText("turn_done", s)).toEqual({ title: "beta finished", sub: "release notes", body: "Finished its turn" });
    expect(toastText("error", s).title).toBe("beta stopped with an error");
    expect(toastText("worker_done", s).body).toBe("A subagent finished");
    // the session named like its project is said once
    expect(toastText("turn_done", { project: "beta", session: "beta" }).sub).toBeNull();
  });
  it("carries what the card asks: the question, or the call a permission is about", () => {
    const q = { kind: "question" as const, tool: null, text: "Merge into main now?" };
    expect(toastText("decision", { project: "beta", session: "s", ask: q }).body).toBe("Merge into main now?");
    const bash = { kind: "permission" as const, tool: "Bash", text: "git push origin main" };
    expect(toastText("decision", { project: "beta", session: "s", ask: bash })).toEqual({
      title: "beta wants to run a command",
      sub: "s",
      body: "Bash: git push origin main",
    });
    const edit = { kind: "permission" as const, tool: "Edit", text: "src/app.ts" };
    expect(toastText("decision", { project: "beta", session: "s", ask: edit }).title).toBe("beta asks for permission");
    // the words belong to the decision only
    expect(toastText("turn_done", { project: "beta", session: "s", ask: q }).body).toBe("Finished its turn");
  });
});

describe("crossedQuotaThreshold — edge, not level", () => {
  it("fires exactly once, on the upward crossing", () => {
    expect(crossedQuotaThreshold(84, 85)).toBe(true);
    expect(crossedQuotaThreshold(80, 91)).toBe(true);
  });

  // The planted negative, and the reason the helper exists at all: the figure is re-parsed up to
  // ten times a second, so a level test would fire on every tick for the rest of the window.
  it("stays silent once it is already over the line", () => {
    expect(crossedQuotaThreshold(85, 85)).toBe(false);
    expect(crossedQuotaThreshold(91, 97)).toBe(false);
  });

  it("stays silent below the line and on the way back down", () => {
    expect(crossedQuotaThreshold(10, 84)).toBe(false);
    expect(crossedQuotaThreshold(97, 3)).toBe(false); // the window reset
  });

  it("treats an UNKNOWN reading as unknown — never as zero", () => {
    // Claude Code prints `?` when it has no figure yet, which the parser keeps as null. Reading
    // that as 0 would manufacture a crossing the moment a real number arrived.
    expect(crossedQuotaThreshold(null, 97)).toBe(false);
    expect(crossedQuotaThreshold(80, null)).toBe(false);
    expect(crossedQuotaThreshold(null, null)).toBe(false);
  });

  it("uses the documented threshold rather than a number typed twice", () => {
    expect(crossedQuotaThreshold(QUOTA_WARN_PCT - 1, QUOTA_WARN_PCT)).toBe(true);
    expect(crossedQuotaThreshold(QUOTA_WARN_PCT - 2, QUOTA_WARN_PCT - 1)).toBe(false);
  });
});

describe("the quota event goes through the SAME policy as the other two", () => {
  it("is silenced by 'only when I am not looking' while the pane is attended", () => {
    const attended: NotifyContext = {
      ...base,
      event: "quota",
      settings: { soundPolicy: "unattended", desktop: true, muted: false },
    };
    expect(shouldNotify(attended).sound).toBe(false);
    expect(shouldNotify({ ...attended, windowFocused: false }).sound).toBe(true);
  });
  it("is silenced by a per-pane mute and by sound policy 'off'", () => {
    expect(shouldNotify({ ...base, event: "quota", paneMuted: true }).sound).toBe(false);
    expect(
      shouldNotify({ ...base, event: "quota", settings: { soundPolicy: "off", desktop: true, muted: false } }).sound,
    ).toBe(false);
  });
  it("says what it is about, without pretending an agent did something", () => {
    expect(toastText("quota", { project: "beta", session: "s" })).toEqual({
      title: "5-hour limit",
      sub: null,
      body: "85% of the 5-hour limit used",
    });
  });
});
