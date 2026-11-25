// Audit L8 (s850): the statusline's model text per source. FAILS BEFORE: modelLabelText did not
// exist and Claude Code's settings default printed as "~opus-5-5" on a Haiku pane before its
// first reply.

import { describe, it, expect } from "vitest";
import { modelLabelText } from "../pane/PaneStatusline";

describe("L8: model label", () => {
  it("an observation shows the model, a configured intent a ~model, anything else \"default\" (R51)", () => {
    expect(modelLabelText("transcript", "claude-haiku-4-5")).toBe("haiku-4-5");
    expect(modelLabelText("cc", "opus-5")).toBe("opus-5");
    expect(modelLabelText("remembered", "sonnet-4-6")).toBe("sonnet-4-6");
    expect(modelLabelText("override", "haiku")).toBe("~haiku");
    expect(modelLabelText("cc-default", "opus-5-5")).toBe("default");
    // T1898: a fresh (not resumed) spawn runs exactly that default, so it is named as ~intent.
    expect(modelLabelText("cc-default", "opus-5-5", true)).toBe("~opus-5-5");
    expect(modelLabelText("unknown", "?")).toBe("default");
  });
});
