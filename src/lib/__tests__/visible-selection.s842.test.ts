// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { visibleSelectionText, isCollapsedContainer } from "@/lib/visible-selection";

// s842 obs 24 — copying a fragment of an assistant message pasted far more than was selected.
//
// The pane's shape, reproduced: two visible messages with a COLLAPSED intermediate one between
// them. Collapsed is `grid-template-rows: 0fr` + `overflow: hidden` (styles.css) — zero height,
// every character still in the document — so the browser's own copy carries it.
function buildPane(): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = `
    <div class="msg" id="a">Visible answer one.</div>
    <div class="lc-collapse"><div class="lc-collapse-inner">THE WHOLE PREVIOUS ANSWER, all of it.</div></div>
    <div class="msg" id="b">Visible answer two.</div>
    <div class="lc-collapse is-open"><div class="lc-collapse-inner">Expanded, so on screen.</div></div>
    <div class="msg" id="c">Visible answer three.</div>`;
  document.body.appendChild(root);
  return root;
}

function rangeOver(root: HTMLElement, fromId: string, toId: string): Range {
  const r = document.createRange();
  r.setStart(root.querySelector(`#${fromId}`)!.firstChild!, 0);
  const endNode = root.querySelector(`#${toId}`)!.firstChild!;
  r.setEnd(endNode, endNode.nodeValue!.length);
  return r;
}

describe("obs 24 — a copy returns what is on screen", () => {
  let root: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = "";
    root = buildPane();
  });

  it("drops a collapsed block that sits between the selection's endpoints", () => {
    const out = visibleSelectionText(rangeOver(root, "a", "b"), root);
    expect(out, "the selection spans a collapsed block, so it must be rewritten").not.toBeNull();
    expect(out).not.toContain("THE WHOLE PREVIOUS ANSWER");
    expect(out).toContain("Visible answer one.");
    expect(out).toContain("Visible answer two.");
  });

  it("keeps a block the operator has EXPANDED — that one is on screen", () => {
    const out = visibleSelectionText(rangeOver(root, "a", "c"), root);
    expect(out).toContain("Expanded, so on screen.");
    expect(out).not.toContain("THE WHOLE PREVIOUS ANSWER");
  });

  it("returns null when nothing hidden is in range, so the browser's own copy stands", () => {
    const r = document.createRange();
    const node = root.querySelector("#b")!.firstChild!;
    r.setStart(node, 0);
    r.setEnd(node, 7);
    expect(visibleSelectionText(r, root)).toBeNull();
  });

  it("copies only the part of a partially selected node", () => {
    const r = document.createRange();
    r.setStart(root.querySelector("#a")!.firstChild!, 8);
    r.setEnd(root.querySelector("#b")!.firstChild!, 7);
    const out = visibleSelectionText(r, root)!;
    expect(out).toContain("answer one.");
    expect(out).not.toContain("Visible answer one");
    expect(out).not.toContain("THE WHOLE PREVIOUS ANSWER");
  });

  it("knows a collapsed container from an open one", () => {
    expect(isCollapsedContainer(root.querySelector(".lc-collapse")!)).toBe(true);
    expect(isCollapsedContainer(root.querySelector(".lc-collapse.is-open")!)).toBe(false);
    expect(isCollapsedContainer(root.querySelector("#a")!)).toBe(false);
  });
});
