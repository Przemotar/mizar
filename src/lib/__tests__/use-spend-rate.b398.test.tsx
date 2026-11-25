// @vitest-environment jsdom
//
// B398 Stage 3: the window's one spend-rate driver says a fired alert only where a gauge shows the
// rate (a plan with a 5-hour figure tracks the episode silently), once however many gauges vote,
// and never again because React remounted a gauge (StrictMode); only the main window says it.
import { StrictMode } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { ALERT_IDLE } from "@/lib/spend-rate";
import { useSpendRateStore, type SpendAlert, type SpendSnapshot } from "@/stores/spendRateStore";
import { SPEND_EVAL_EVERY_MS } from "@/lib/spend-rate-driver";
import { __setSpendAlertSinkForTests, __spendRateUsersForTests, useSpendRateAlerts } from "../use-spend-rate";
import { handOffSpendAlert } from "../spend-alert";
import { DEFAULT_ATTENTION_SETTINGS } from "@/lib/attention";

const SNAP: SpendSnapshot = {
  ratePerH: 13,
  spark: new Array(30).fill(13),
  usual: { usdPerHour: 4, basis: "last-24h", n: 24 },
  multiple: 3.3,
  alertMultiple: 3.3,
  tone: "red",
  top: [],
};

const ALERT: SpendAlert = { atMs: 1, sessionUuid: "u-beta", multiple: 3.3, name: "beta", model: "Opus 5.5", subagents: 6 };

let fireNext = false;
const sink = vi.fn();

function Gauge({ vote }: { vote: boolean }) {
  useSpendRateAlerts(vote);
  return null;
}

/** The store fires an alert on the next evaluation; the driver's 30 s beat runs it. */
function fireOnNextBeat() {
  fireNext = true;
  act(() => {
    vi.advanceTimersByTime(SPEND_EVAL_EVERY_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fireNext = false;
  sink.mockReset();
  __setSpendAlertSinkForTests(sink);
  useSpendRateStore.setState({
    marks: {},
    minutes: {},
    longSteps: {},
    hours: [],
    info: {},
    alert: ALERT_IDLE,
    lastAlert: null,
    evaluate: () => {
      if (fireNext) {
        fireNext = false;
        useSpendRateStore.setState({ lastAlert: { ...ALERT, atMs: Date.now() } });
      }
      return SNAP;
    },
  });
});

afterEach(() => {
  cleanup();
  __setSpendAlertSinkForTests(null);
  vi.useRealTimers();
});

describe("the alert vote", () => {
  it("no gauge shows the rate (a plan with a 5-hour figure): the episode is tracked, nothing is said", () => {
    render(<Gauge vote={false} />);
    expect(__spendRateUsersForTests()).toBe(1);
    fireOnNextBeat();
    expect(useSpendRateStore.getState().lastAlert).not.toBeNull();
    expect(sink).not.toHaveBeenCalled();
  });

  it("two gauges showing the rate (the corner and the peek sidebar): said exactly once", () => {
    render(
      <>
        <Gauge vote />
        <Gauge vote />
      </>,
    );
    expect(__spendRateUsersForTests()).toBe(2);
    fireOnNextBeat();
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0]![0]).toMatchObject({ name: "beta", subagents: 6 });
  });

  it("one gauge votes yes, one no: said once", () => {
    render(
      <>
        <Gauge vote={false} />
        <Gauge vote />
      </>,
    );
    fireOnNextBeat();
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it("StrictMode's remount restarts the driver without saying an old alert again", () => {
    render(
      <StrictMode>
        <Gauge vote />
      </StrictMode>,
    );
    expect(__spendRateUsersForTests()).toBe(1);
    fireOnNextBeat();
    expect(sink).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(SPEND_EVAL_EVERY_MS * 4);
    });
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it("a gauge remounting after an alert fired does not say it again", () => {
    const first = render(<Gauge vote />);
    fireOnNextBeat();
    first.unmount();
    expect(__spendRateUsersForTests()).toBe(0);
    render(<Gauge vote />);
    act(() => {
      vi.advanceTimersByTime(SPEND_EVAL_EVERY_MS * 2);
    });
    expect(sink).toHaveBeenCalledTimes(1);
  });
});

describe("only the main window says it", () => {
  const deps = (label: () => Promise<string>) => ({
    windowLabel: label,
    settings: () => DEFAULT_ATTENTION_SETTINGS,
    windowFocused: () => false,
    playSound: vi.fn(),
    notify: vi.fn(),
    now: () => 10_000_000,
  });

  it("a detached pane window stays silent", async () => {
    const d = deps(async () => "detached-1");
    expect(await handOffSpendAlert(ALERT, null, d)).toBeNull();
    expect(d.playSound).not.toHaveBeenCalled();
    expect(d.notify).not.toHaveBeenCalled();
  });

  it("the main window says it; no window API (tests, the gate) counts as the main window", async () => {
    const main = deps(async () => "main");
    expect(await handOffSpendAlert(ALERT, "t-beta", main)).toEqual({ sound: true, desktop: true });
    expect(main.notify).toHaveBeenCalledTimes(1);
    const none = deps(() => Promise.reject(new Error("outside Tauri")));
    expect(await handOffSpendAlert(ALERT, null, { ...none, now: () => 99_000_000 })).not.toBeNull();
  });
});
