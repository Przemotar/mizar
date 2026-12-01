// @vitest-environment jsdom
// B762: the startup trace says what each pane shows and logs only what changed.
import { describe, expect, it } from "vitest";
import { changesOf, paneShows } from "@/lib/startup-trace";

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
