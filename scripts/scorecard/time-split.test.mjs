// MZ-4 2a: the scorecard's Mizar times split into the measuring artifact (text the runner could not
// type into the web view) and the app's own time.
import { describe, expect, it } from "vitest";
import { isTextEntry, parseLog, splitRun, stepsOf, typedEntryPrice } from "./time-split.mjs";

const mizar = [
  "+0.0s SAY: STEP 1: Launch the product.",
  '+0.5s DO: pc_launch {"command":"x"}',
  "+4.0s SAY: STEP 2: Type the path.",
  '+4.5s DO: pc_keys {"window":1,"text":"/opt/alpha"}',
  "+8.0s SAY: Text did not land. RETRY: set value via UI Automation.",
  '+9.0s DO: pc_ui {"window":1}',
  '+12.0s DO: pc_act {"window":1,"element":"0.1","action":"set_value","value":"/opt/alpha"}',
  "+16.0s SAY: STEP 3: Click Add.",
  '+16.5s DO: pc_act {"window":1,"element":"0.2","action":"invoke"}',
  "+20.0s SAY: done",
].join("\n");
const cli = [
  "+0.0s SAY: STEP 1: Start claude.",
  '+0.5s DO: pc_keys {"window":2,"text":"claude"}',
  "+3.0s SAY: STEP 2: Send it.",
  '+3.2s DO: pc_keys {"window":2,"text":"hi"}',
  "+8.0s SAY: done",
].join("\n");

describe("time-split (MZ-4 2a)", () => {
  it("reads the log into steps with their spans and calls", () => {
    const s = stepsOf(parseLog(mizar));
    expect(s.map((x) => [x.t0, x.t1, x.calls.length])).toEqual([[0, 4, 1], [4, 8, 1], [8, 16, 2], [16, 20, 1], [20, 20, 0]]);
  });
  it("a step that sets text through UI Automation or says the typed text did not land is text entry", () => {
    const s = stepsOf(parseLog(mizar));
    expect(s.map(isTextEntry)).toEqual([false, false, true, false, false]);
  });
  it("prices one typed entry at the CLI runner's median and counts only the rest as the artifact", () => {
    const price = typedEntryPrice(stepsOf(parseLog(cli)));
    expect(price).toBe(5); // steps of 3 s and 5 s, one entry each: the upper median
    expect(splitRun(stepsOf(parseLog(mizar)), 20, price)).toEqual({ total: 20, textSteps: 8, entries: 1, artifact: 3, app: 17, steps: 5 });
  });
});
