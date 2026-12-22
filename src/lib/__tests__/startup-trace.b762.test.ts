// @vitest-environment jsdom
// B762: the startup trace says what each pane shows and logs only what changed.
import { describe, expect, it, vi } from "vitest";
import { listRowsInView } from "@/lib/list-in-view";
import { changesOf, paneShows, startStartupTrace } from "@/lib/startup-trace";

const pane = (html: string) => {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
};

describe("B762: the startup trace", () => {
  it("names what a pane shows", () => {
    expect(paneShows(pane(""))).toBe("nothing");
    expect(paneShows(pane(`<div data-testid="spawning-overlay"></div><div data-testid="resume-loading"></div>`))).toBe("starting+loading");
    expect(paneShows(pane(`<div data-testid="transcript-last-screen"></div>`))).toBe("last-screen");
    expect(paneShows(pane(`<div data-testid="virtuoso-item-list"><div data-index="0"></div></div>`))).toMatch(/^list/);
  });
  it("logs only the panes whose state changed, and a pane that went", () => {
    expect(changesOf(["loading", "list"], ["last-screen", "list"])).toEqual(["pane 0: loading -> last-screen"]);
    expect(changesOf(["list"], [])).toEqual(["pane 0: list -> gone"]);
    expect(changesOf([], ["starting"])).toEqual(["pane 0: - -> starting"]);
  });
});

// B905: the trace measured every drawn row of every pane, from the top, each frame of the first 12 s:
// 200-320 ms of script a second with nine panes, in every build. FAILS BEFORE: 36 reads, and a frame asked for.
describe("B905: the trace is cheap, and a public build has none", () => {
  it("a list at its end is known from its last row", () => {
    const root = pane(`<div data-testid="transcript"><div data-testid="virtuoso-item-list">${Array.from({ length: 40 }, (_, i) => `<div data-index="${i}"></div>`).join("")}</div></div>`);
    const view = root.querySelector<HTMLElement>("[data-testid='transcript']")!;
    const rect = (top: number, height: number) => vi.fn(() => ({ top, height, bottom: top + height }) as DOMRect);
    view.getBoundingClientRect = rect(0, 100);
    const rows = [...root.querySelectorAll<HTMLElement>("[data-index]")];
    const reads = rows.map((r, i) => (r.getBoundingClientRect = rect(80 - (39 - i) * 20, 20)));
    reads.slice(0, 35).forEach((_, i) => expect(rows[i]!.getBoundingClientRect().bottom).toBeLessThanOrEqual(0));
    reads.forEach((r) => r.mockClear());
    expect(listRowsInView(root, view)).toBe(true);
    expect(reads.reduce((n, r) => n + r.mock.calls.length, 0)).toBe(1);
    expect(view.getBoundingClientRect).toHaveBeenCalledTimes(1);
  });
  it("without the flight recorder it asks for no frame", () => {
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    startStartupTrace(() => {}, 12_000, false);
    expect(frame).not.toHaveBeenCalled();
    startStartupTrace(() => {}, 12_000, true);
    expect(frame).toHaveBeenCalledTimes(1);
    frame.mockRestore();
  });
});
