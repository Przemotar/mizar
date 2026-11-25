// @vitest-environment jsdom
// T1898 (owner s853): "when I start a new session in a project it does not show 'opus-5-5' at the
// bottom but 'opus', and the same at the top of the session". FAILS BEFORE: the picker stores the family alias and both
// the statusline chip and the session header card printed it verbatim (`~opus`, "Opus").
// The expected ids come from the catalog itself, so the test does not rot on the next release.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { aliasTarget } from "@/generated/cc-capabilities";
import { resolveModelAlias, resolveModelChip } from "@/lib/session-model-memo";
import { modelLabelText } from "../pane/PaneStatusline";
import { ClaudeBanner } from "../stream-view/ClaudeBanner";
import { useLiveModelStore } from "@/stores/liveModelStore";

const OPUS = aliasTarget("opus")!.id; // e.g. claude-opus-5-5
const OPUS_SHORT = OPUS.replace(/^claude-/, "");

describe("T1898: an alias resolves to the model Claude Code's catalog names", () => {
  it("the alias the picker stores resolves; [1m] survives; a concrete id is untouched", () => {
    expect(OPUS).toMatch(/^claude-opus-\d/);
    expect(resolveModelAlias("opus")).toBe(OPUS);
    expect(resolveModelAlias("opus[1m]")).toBe(`${OPUS}[1m]`);
    expect(resolveModelAlias("claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5-20251001");
  });

  it("an alias the catalog does not know stays the alias - never a guess", () => {
    expect(resolveModelAlias("zephyr")).toBe("zephyr");
  });

  it("THE CASE: a new session launched on `opus` shows ~opus-5-5 on the bottom chip", () => {
    const chip = resolveModelChip({ override: "opus", ccDefault: "claude-sonnet-5" });
    expect(chip).toEqual({ model: OPUS, source: "override", alias: "opus" });
    expect(modelLabelText(chip.source, chip.model)).toBe(`~${OPUS_SHORT}`);
  });

  it("after the first turn the transcript's model wins, confirmed (no tilde)", () => {
    const chip = resolveModelChip({ transcript: "claude-haiku-4-5", override: "opus" });
    expect(modelLabelText(chip.source, chip.model)).toBe("haiku-4-5");
  });

  it("a NEW session on Claude Code's default names that default; a resumed one keeps the dash", () => {
    const chip = resolveModelChip({ ccDefault: "opus" });
    expect(modelLabelText(chip.source, chip.model, true)).toBe(`~${OPUS_SHORT}`);
    expect(modelLabelText(chip.source, chip.model, false)).toBe("default");
  });
});

describe("T1898: the session header card", () => {
  const SID = "sess-t1898";
  beforeEach(() => useLiveModelStore.getState().clearAll());
  afterEach(cleanup);

  const banner = (ccModel: string | null) =>
    render(
      <ClaudeBanner info={null} fallbackCwd="C:/x" agentId="a" effort="auto" claudeMdSize={null} ccModel={ccModel} sessionId={SID} />,
    );

  it("a spawn model given as an alias is named by version, marked unconfirmed", () => {
    banner("opus");
    const el = screen.getByTestId("banner-model");
    expect(el.textContent).toBe(`~${resolveDisplay(OPUS)}`);
  });

  it("the chip's intent shows with ~, the chip's observation without", () => {
    banner(null);
    act(() => {
      useLiveModelStore.getState().setLiveModel(SID, { model: OPUS, modelObserved: false, effort: null, effortSource: "unknown" });
    });
    expect(screen.getByTestId("banner-model").textContent).toBe(`~${resolveDisplay(OPUS)}`);
    act(() => {
      useLiveModelStore.getState().setLiveModel(SID, { model: OPUS, modelObserved: true, effort: null, effortSource: "unknown" });
    });
    expect(screen.getByTestId("banner-model").textContent).toBe(resolveDisplay(OPUS));
  });
});

/** "claude-opus-5-5" -> "Opus 5.5", the card's own spelling. */
function resolveDisplay(id: string): string {
  const [family, ...ver] = id.replace(/^claude-/, "").split("-");
  return `${family!.charAt(0).toUpperCase()}${family!.slice(1)} ${ver.join(".")}`;
}
