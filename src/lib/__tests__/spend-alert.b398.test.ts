// B398 Stage 3: the spend alert's wording and its channel (the attention policy: sound per the
// sound policy and the mute, a desktop toast only while the window is unfocused).
import { describe, it, expect, beforeEach, vi } from "vitest";
import { DEFAULT_ATTENTION_SETTINGS } from "@/lib/attention";
import { SPEND_TOAST_TITLE, deliverSpendAlert, resetSpendAlertThrottle, spendAlertBody } from "../spend-alert";
import type { SpendAlert } from "@/stores/spendRateStore";

const ALERT: SpendAlert = { atMs: 1, sessionUuid: "u-beta", multiple: 3.43, name: "beta", model: "Opus 5.5", subagents: 6 };

beforeEach(() => resetSpendAlertThrottle());

describe("spendAlertBody", () => {
  it("names the session, its model, its subagents and the multiple", () => {
    expect(spendAlertBody(ALERT)).toBe("beta · Opus 5.5 · 6 subagents · 3.4× your usual pace");
  });
  it("leaves out what is not known, says one subagent in the singular", () => {
    expect(spendAlertBody({ multiple: 3, name: null, model: null })).toBe("3.0× your usual pace");
    expect(spendAlertBody({ ...ALERT, subagents: 1 })).toBe("beta · Opus 5.5 · 1 subagent · 3.4× your usual pace");
    expect(spendAlertBody({ ...ALERT, subagents: 0, multiple: 12.4 })).toBe("beta · Opus 5.5 · 12× your usual pace");
  });
});

function channel(focused: boolean, settings = DEFAULT_ATTENTION_SETTINGS) {
  return {
    settings: () => settings,
    windowFocused: () => focused,
    playSound: vi.fn(),
    notify: vi.fn(),
    dispatch: vi.fn(),
    now: () => 1_000_000,
  };
}

describe("deliverSpendAlert", () => {
  it("window in the background: the sound and one desktop toast on the session's pane", () => {
    const c = channel(false);
    expect(deliverSpendAlert(ALERT, "t-beta", c)).toEqual({ sound: true, desktop: true });
    expect(c.playSound).toHaveBeenCalledTimes(1);
    expect(c.notify).toHaveBeenCalledWith(SPEND_TOAST_TITLE, "beta · Opus 5.5 · 6 subagents · 3.4× your usual pace", "t-beta");
    expect(c.dispatch).toHaveBeenCalledWith(expect.objectContaining({ event: "spend", tabId: "t-beta", desktop: true }));
  });

  it("window focused: the sound only, no toast (the owner's toast rule)", () => {
    const c = channel(true);
    expect(deliverSpendAlert(ALERT, null, c)).toEqual({ sound: true, desktop: false });
    expect(c.notify).not.toHaveBeenCalled();
  });

  it("sounds off and toasts off: nothing is said, the audit event still goes out (the mute itself is the sound player's, T1886)", () => {
    const c = channel(false, { ...DEFAULT_ATTENTION_SETTINGS, soundPolicy: "off", desktop: false, muted: false });
    expect(deliverSpendAlert(ALERT, null, c)).toEqual({ sound: false, desktop: false });
    expect(c.playSound).not.toHaveBeenCalled();
    expect(c.notify).not.toHaveBeenCalled();
    expect(c.dispatch).toHaveBeenCalledTimes(1);
  });
});
