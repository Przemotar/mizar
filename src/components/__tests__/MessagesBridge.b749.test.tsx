// @vitest-environment jsdom
//
// B749 (found by the frame pass, B745): between a restored history's last screen and its list the
// history vanished for ~170 ms - Virtuoso keeps its first rows hidden while it measures them. The
// last screen stays over the list until a list row is really visible; this is that test.
import { describe, it, expect } from "vitest";
import { listShowsRows } from "@/components/claude/Messages";

const make = (html: string) => {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
};

describe("B749: when the list shows its rows", () => {
  it("not without a list or a row", () => {
    expect(listShowsRows(null)).toBe(false);
    expect(listShowsRows(make(`<div data-testid="virtuoso-item-list"></div>`))).toBe(false);
  });

  it("not while the list keeps its rows hidden to measure them", () => {
    const root = make(`<div style="visibility: hidden"><div data-testid="virtuoso-item-list"><div data-index="0">row</div></div></div>`);
    expect(listShowsRows(root)).toBe(false);
  });

  // B762 (his restart trace 1.12): the first row can stay hidden while a later one already shows
  it("yes when a later row is visible though the first is not", () => {
    const root = make(`<div><div data-testid="virtuoso-item-list"><div data-index="0" style="visibility: hidden">a</div><div data-index="1">b</div></div></div>`);
    expect(listShowsRows(root)).toBe(true);
  });

  it("yes once a row is visible", () => {
    const root = make(`<div><div data-testid="virtuoso-item-list"><div data-index="0">row</div></div></div>`);
    expect(listShowsRows(root)).toBe(true);
  });
});
