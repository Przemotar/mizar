// @vitest-environment jsdom
//
// Covers SpinnerRow — the live per-pane activity row the user watches across the
// 4-6 pane non-stop workflow. Props-only (no store/tauri). Assertions read
// container.textContent because the detail renders as fragmented spans/text nodes.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { SpinnerRow } from "../SpinnerRow";

afterEach(cleanup);

describe("SpinnerRow (live per-pane activity — T630/T617)", () => {
  it("shows claude's live activity verbatim when provided (off-`-p` PTY path)", () => {
    const { container } = render(
      <SpinnerRow startedAt={Date.now()} liveActivity="12s · ↓ 2.3k tokens · thinking with xhigh effort" />,
    );
    expect(container.textContent).toContain("↓ 2.3k tokens · thinking with xhigh effort");
  });

  it("reformats a raw 'Ns' past a minute into m/s (T617 — claude TUI emits bare seconds)", () => {
    const { container } = render(
      <SpinnerRow startedAt={Date.now()} liveActivity="166s · ↓ 1.0k tokens" />,
    );
    // 166s → "2m 46s"; the leading bare-seconds must be humanized.
    expect(container.textContent).toContain("2m 46s");
    expect(container.textContent).not.toContain("166s");
  });

  it("uses claude's real spinner verb (liveVerb) over the random rotating one", () => {
    const { container } = render(
      <SpinnerRow startedAt={Date.now()} liveVerb="Hatching" liveActivity="3s" />,
    );
    expect(container.textContent).toContain("Hatching");
  });

  it("R54: a start stamped a moment in the future reads 0s, never a negative time", () => {
    const { container } = render(<SpinnerRow startedAt={Date.now() + 5000} phase="working" />);
    // A minus before a digit ("-5s"); /-d/ also matched the verb "Razzle-dazzling" (a flake).
    expect(container.textContent).not.toMatch(/-\d/);
    expect(container.textContent).toContain("(0s");
  });

  it("working phase (no liveActivity) shows the interrupt hint", () => {
    const { container } = render(<SpinnerRow startedAt={Date.now()} phase="working" />);
    expect(container.textContent).toContain("esc to interrupt");
  });

  it("thinking phase surfaces the effort level", () => {
    const { container } = render(
      <SpinnerRow startedAt={Date.now()} phase="thinking" effort="xhigh" />,
    );
    expect(container.textContent).toContain("thinking with xhigh effort");
    expect(container.textContent).not.toContain("esc to interrupt");
  });

  it("renders token counts when present (synthetic path)", () => {
    const { container } = render(
      <SpinnerRow startedAt={Date.now()} phase="working" inputTokens={1500} outputTokens={3200} />,
    );
    expect(container.textContent).toContain("↑ 1.5k");
    expect(container.textContent).toContain("↓ 3.2k");
  });

  // s804 (user-reported: "I cannot see the thinking and the live status that the raw terminal has").
  // The row used to carry only time and tokens while Claude Code's own screen said what it was
  // DOING. Both strings below are verbatim from a live capture.
  it("shows what Claude Code says it is doing, and the command under it", () => {
    const { container } = render(
      <SpinnerRow
        startedAt={Date.now()}
        phase="working"
        liveWork="Thinking for 8s, reading 2 files, running 2 shell commands"
        liveWorkDetail={"$ sed -n '1,50p' ab_tests/index.md"}
      />,
    );
    expect(container.textContent).toContain("running 2 shell commands");
    expect(container.textContent).toContain("sed -n '1,50p'");
  });

  // T1770 F13 (s846 11:49): CC draws the detail block ABOVE its spinner line, then the spinner,
  // then the Tip (not mirrored since B168). The launcher drew the spinner first - this asserts the
  // DOM order matches CC's.
  it("orders the detail block above the spinner line", () => {
    const { container } = render(
      <SpinnerRow
        startedAt={Date.now()}
        phase="working"
        liveVerb="Hullaballooing"
        liveWork="Thinking for 6s, running 2 shell commands"
        liveWorkDetail={"$ ls -t"}
      />,
    );
    // B801: the row's content sits in its held-height wrapper
    const row = container.querySelector("[data-testid='spinner-row-content']")!;
    const children = [...row.children];
    const detailIdx = children.findIndex((c) => c.textContent?.includes("running 2 shell commands"));
    const spinnerIdx = children.findIndex((c) => c.textContent?.includes("Hullaballooing"));
    expect(detailIdx).toBeGreaterThanOrEqual(0);
    expect(spinnerIdx).toBeGreaterThan(detailIdx);
  });

  it("renders nothing extra when Claude Code reports no activity", () => {
    const { container } = render(<SpinnerRow startedAt={Date.now()} phase="working" />);
    expect(container.textContent).not.toContain("Thinking for");
  });

  it("shows the summary alone when there is no continuation line", () => {
    const { container } = render(
      <SpinnerRow startedAt={Date.now()} phase="working" liveWork="Thinking for 3s" />,
    );
    expect(container.textContent).toContain("Thinking for 3s");
  });
});

describe("B470 the live row's detail opens on a click", () => {
  const row = (rest?: string) => <SpinnerRow startedAt={Date.now()} liveWork="A sentence" liveWorkSentence liveWorkDetail="$ first row" liveWorkDetailRest={rest} />;

  it("shows one line, then every row, then one line again", () => {
    render(row("second row"));
    const el = screen.getByTestId("live-work-detail");
    expect(el.textContent).toBe("$ first row");
    fireEvent.click(el);
    expect(el.getAttribute("aria-expanded")).toBe("true");
    expect(el.textContent).toContain("second row");
    fireEvent.click(el);
    expect(el.textContent).toBe("$ first row");
  });

  it("offers nothing when there is nothing more to see", () => {
    render(row());
    const el = screen.getByTestId("live-work-detail");
    expect(el.getAttribute("role")).toBeNull();
    fireEvent.click(el);
    expect(el.getAttribute("aria-expanded")).toBeNull();
  });
});

describe("SpinnerRow verb rotation (B450)", () => {
  it("runs no interval of its own: the verb turns on the shared clock's tick, every 4 s of elapsed time", () => {
    const si = vi.spyOn(globalThis, "setInterval");
    const start = Date.now();
    const { container, rerender, unmount } = render(<SpinnerRow startedAt={start} />);
    const verbOf = () => container.querySelector(".lc-spinner-verb")?.firstChild?.textContent ?? "";
    const first = verbOf();
    expect(first).not.toBe("");
    // the same 4 s turn: the verb holds, however often the row re-renders
    rerender(<SpinnerRow startedAt={start} outputTokens={1} />);
    rerender(<SpinnerRow startedAt={start} outputTokens={2} />);
    expect(verbOf()).toBe(first);
    expect(si).not.toHaveBeenCalled();
    si.mockRestore();
    unmount();
  });
});
