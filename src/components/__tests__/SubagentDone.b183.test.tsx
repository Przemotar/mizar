// @vitest-environment jsdom
//
// B183 (9): the "N done" chip says a live finish once - its mark pops and its count cross-fades only
// when a running subagent turns done while the strip shows; never on mount (a resumed session with
// finished subagents), never when only the done count changes, never under Motion Off. The strip
// owns the question, so the pop survives the header swapping (the B127 self-fold when the last
// running one ends draws the collapsed header, a new instance).

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { SubagentsHeader, useSubagentFinish } from "@/components/claude/SubagentStrip";

/** The strip's shape: the finish is asked above, the header drawn folded once nothing runs. */
function Strip({ running, done }: { running: number; done: number }) {
  const finish = useSubagentFinish(running, done);
  return running > 0 ? (
    <div key="open">
      <SubagentsHeader expanded running={running} done={done} onToggle={() => {}} finish={finish} />
    </div>
  ) : (
    <section key="folded">
      <SubagentsHeader expanded={false} running={running} done={done} onToggle={() => {}} finish={finish} />
    </section>
  );
}
const chip = () => screen.getByTestId("subagents-count-done");

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});

describe("B183 (9) the done chip on a live finish", () => {
  it("a mount with finished subagents plays nothing", () => {
    render(<Strip running={0} done={6} />);
    expect(chip().className).not.toContain("lc-b183-done-live");
    expect(chip().querySelector(".lc-b183-fade")).toBeNull();
    expect(chip().textContent).toBe("6 done");
  });

  it("running -> done pops the mark and cross-fades the count", () => {
    const { rerender } = render(<Strip running={2} done={1} />);
    rerender(<Strip running={1} done={2} />);
    expect(chip().className).toContain("lc-b183-done-live");
    expect(chip().querySelector(".lc-b183-fade")?.textContent).toBe("2");
    expect(chip().textContent).toBe("2 done");
  });

  it("the last running one ending still pops, in the folded header drawn next", () => {
    const { rerender } = render(<Strip running={1} done={8} />);
    rerender(<Strip running={0} done={9} />);
    expect(chip().className).toContain("lc-b183-done-live");
  });

  it("a done count that grows without a running one ending (history arriving) stays still", () => {
    const { rerender } = render(<Strip running={0} done={1} />);
    rerender(<Strip running={0} done={4} />);
    expect(chip().className).not.toContain("lc-b183-done-live");
  });

  it("Motion Off: no pop", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { rerender } = render(<Strip running={2} done={1} />);
    rerender(<Strip running={1} done={2} />);
    expect(chip().className).not.toContain("lc-b183-done-live");
  });
});
