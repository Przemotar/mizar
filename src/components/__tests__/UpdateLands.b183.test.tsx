// @vitest-environment jsdom
//
// B183 (20): the update lands. The download bar and the /compact bar move by transform (scaleX), not
// width; a download that turns "ready" while the view shows it pops the ready line's check and
// cross-fades its words - never a view opened on "ready", never under Motion Off.

import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { UpdateProgress, UpdateStatusLine } from "@/components/updates/UpdateParts";
import { CompactProgressRow } from "@/components/claude/SpinnerRow";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";

const css = readFileSync(join(__dirname, "../../styles.css"), "utf8");
const block = css.slice(css.indexOf("B183 batch 3b"));

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});

describe("B183 (20) bars by transform", () => {
  it("the download fill is scaled from the left, the loop is a separate element", () => {
    act(() => useReleaseUpdateStore.setState({ downloaded: 0, total: null }));
    const { container } = render(<UpdateProgress />);
    expect(container.querySelector(".fill.is-indeterminate")).not.toBeNull();
    expect(screen.queryByTestId("update-progress-fill")).toBeNull();
    act(() => useReleaseUpdateStore.setState({ downloaded: 64, total: 100 }));
    const fill = screen.getByTestId("update-progress-fill");
    expect(fill.style.transform).toBe("scaleX(0.64)");
    expect(fill.style.width).toBe("");
    expect(block).toMatch(/\.lc-upd-progress \.bar \.fill\.is-determinate \{[^}]*transition: transform var\(--motion-move\)/);
  });

  it("the /compact fill is scaled from the left", () => {
    render(<CompactProgressRow progress={{ label: "Compacting conversation", elapsed: null, percent: 50, filled: 20, total: 40 }} />);
    const fill = screen.getByTestId("compact-progress-fill");
    expect(fill.style.transform).toBe("scaleX(0.5)");
    expect(fill.className).toBe("lc-compact-fill");
    expect(block).toMatch(/\.lc-compact-fill \{ transition: transform var\(--motion-move\)/);
  });
});

describe("B183 (20) the ready line on a live landing", () => {
  const ready = () => screen.getByTestId("update-status-ready");

  it("a view opened on ready plays nothing", () => {
    render(<UpdateStatusLine phase="ready" error={null} />);
    expect(ready().className).not.toContain("lc-b183-landed");
  });

  it("downloading -> ready pops the check and fades the line in", () => {
    const { rerender } = render(<UpdateStatusLine phase="downloading" error={null} />);
    rerender(<UpdateStatusLine phase="ready" error={null} />);
    expect(ready().className).toContain("lc-b183-landed");
    expect(block).toMatch(/\.lc-upd-status\.lc-b183-landed svg \{ animation: lc-check-pop var\(--motion-glide\)/);
    expect(block).toMatch(/\.lc-upd-status\.lc-b183-landed \{ animation: lc-fade var\(--motion-fast\)/);
  });

  it("a re-check that finds a held download (checking -> ready) stays still", () => {
    const { rerender } = render(<UpdateStatusLine phase="checking" error={null} />);
    rerender(<UpdateStatusLine phase="ready" error={null} />);
    expect(ready().className).not.toContain("lc-b183-landed");
  });

  it("Motion Off: no pop", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { rerender } = render(<UpdateStatusLine phase="downloading" error={null} />);
    rerender(<UpdateStatusLine phase="ready" error={null} />);
    expect(ready().className).not.toContain("lc-b183-landed");
  });
});
