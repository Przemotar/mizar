// @vitest-environment jsdom
// B341 (2): `/ui/click` dispatches the sequence a real mouse click makes. A bare `el.click()` sent
// `click` only, so a pane (it activates on pointerdown) never became active and a Radix menu (it
// opens on pointerdown) never opened under the driver.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { runUiDriverCommand } from "../ui-driver";

afterEach(() => {
  cleanup();
  // the hit-test tests give jsdom a layout engine's one missing call; take it away again
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
});

/** A box for jsdom, which has no layout: rect + a non-empty client rect list. */
function giveBox(el: Element, x: number, y: number, w: number, h: number) {
  el.getBoundingClientRect = () => ({ x, y, width: w, height: h, top: y, left: x, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;
  el.getClientRects = () => [el.getBoundingClientRect()] as unknown as DOMRectList;
}

describe("runUiDriverCommand click - the full pointer sequence (B341)", () => {
  it("opens a Radix DropdownMenu, which listens on pointerdown only", () => {
    render(
      <DropdownMenu.Root>
        <DropdownMenu.Trigger data-testid="menu">Menu</DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content>
            <DropdownMenu.Item>One</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>,
    );
    const trigger = document.querySelector("[data-testid='menu']")!;
    expect(trigger.getAttribute("data-state")).toBe("closed");
    let r!: ReturnType<typeof runUiDriverCommand>;
    act(() => {
      r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='menu']" } }, document);
    });
    expect(r.ok).toBe(true);
    expect(trigger.getAttribute("data-state")).toBe("open");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("fires a React onPointerDownCapture (how a pane activates) before the click", () => {
    const seen: string[] = [];
    render(
      <div data-testid="pane" onPointerDownCapture={() => seen.push("pane:pointerdown")}>
        <button data-testid="inner" onClick={() => seen.push("click")}>Inner</button>
      </div>,
    );
    act(() => {
      runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='inner']" } }, document);
    });
    expect(seen).toEqual(["pane:pointerdown", "click"]);
  });

  it("dispatches the events in a real click's order, as a primary mouse button at the centre", () => {
    document.body.innerHTML = "<div id='root'><button data-testid='go'>Go</button></div>";
    const btn = document.querySelector<HTMLElement>("[data-testid='go']")!;
    // jsdom has no layout: give the button a rect so the centre is a real number.
    btn.getBoundingClientRect = () => ({ x: 10, y: 20, width: 40, height: 10, top: 20, left: 10, right: 50, bottom: 30, toJSON: () => ({}) }) as DOMRect;
    const order: string[] = [];
    const types = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"];
    for (const t of types) {
      btn.addEventListener(t, (e) => {
        order.push(t);
        if (t.startsWith("pointer")) {
          const pe = e as PointerEvent;
          expect(pe.pointerType).toBe("mouse");
          expect(pe.isPrimary).toBe(true);
        }
        if (e instanceof MouseEvent) {
          expect(e.button).toBe(0);
          expect([e.clientX, e.clientY]).toEqual([30, 25]);
        }
      });
    }
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document);
    expect(r.ok).toBe(true);
    expect(order).toEqual(types);
    expect(document.activeElement).toBe(btn);
  });

  it("a cancelled pointerdown suppresses mousedown/mouseup and focus but still clicks, as a browser does", () => {
    document.body.innerHTML = "<button data-testid='go'>Go</button>";
    const btn = document.querySelector<HTMLElement>("[data-testid='go']")!;
    const order: string[] = [];
    btn.addEventListener("pointerdown", (e) => e.preventDefault());
    for (const t of ["mousedown", "mouseup", "click"]) btn.addEventListener(t, () => order.push(t));
    runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document);
    expect(order).toEqual(["click"]);
    expect(document.activeElement).not.toBe(btn);
  });

  it("a cancelled mousedown keeps focus where it was", () => {
    document.body.innerHTML = "<input data-testid='keep' /><button data-testid='go'>Go</button>";
    const keep = document.querySelector<HTMLElement>("[data-testid='keep']")!;
    keep.focus();
    document.querySelector("[data-testid='go']")!.addEventListener("mousedown", (e) => e.preventDefault());
    runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document);
    expect(document.activeElement).toBe(keep);
  });

  it("a press on plain content blurs the focused composer, as a real click does", () => {
    document.body.innerHTML = "<textarea data-testid='composer'></textarea><div data-testid='row'>a reply</div>";
    const composer = document.querySelector<HTMLElement>("[data-testid='composer']")!;
    composer.focus();
    runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='row']" } }, document);
    expect(document.activeElement).toBe(document.body);
  });

  it("an element its own pointerdown removed is not reported as clicked (S1)", () => {
    document.body.innerHTML = "<div id='host'><button data-testid='go'>Go</button></div>";
    const btn = document.querySelector("[data-testid='go']")!;
    let clicked = 0;
    btn.addEventListener("pointerdown", () => btn.remove());
    btn.addEventListener("click", () => (clicked += 1));
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/^DETACHED_ON_POINTERDOWN:\[data-testid='go'\]/);
    expect(clicked).toBe(0);
  });

  it("refuses a hidden element by name, unless forced", () => {
    document.body.innerHTML = "<button data-testid='go' style='display:none'>Go</button>";
    let clicked = 0;
    document.querySelector("[data-testid='go']")!.addEventListener("click", () => (clicked += 1));
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document);
    expect(r.error).toBe("NOT_VISIBLE:[data-testid='go']");
    expect(clicked).toBe(0);
    expect(runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']", force: true } }, document).ok).toBe(true);
    expect(clicked).toBe(1);
  });

  it("a row scrolled out of its own list is scrolled into it, then clicked", () => {
    document.body.innerHTML = "<button data-testid='row'>C21</button><div data-testid='below'></div>";
    const row = document.querySelector<HTMLElement>("[data-testid='row']")!;
    const below = document.querySelector("[data-testid='below']")!;
    let scrolled = false;
    let clicked = 0;
    row.scrollIntoView = () => void (scrolled = true);
    row.addEventListener("click", () => clicked++);
    const box = { x: 0, y: 0, width: 60, height: 40, top: 0, left: 0, right: 60, bottom: 40, toJSON: () => ({}) };
    row.getBoundingClientRect = () => box as DOMRect;
    row.getClientRects = () => [box] as unknown as DOMRectList;
    const doc = document as unknown as { elementFromPoint?: unknown };
    const before = doc.elementFromPoint;
    doc.elementFromPoint = () => (scrolled ? row : below);
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='row']" } }, document);
    doc.elementFromPoint = before;
    expect(r.ok).toBe(true);
    expect(clicked).toBe(1);
  });

  it("with a layout engine: a covered centre is OCCLUDED, a child at the centre is a hit, a 0x0 box is NOT_VISIBLE (S2)", () => {
    document.body.innerHTML = "<button data-testid='go'><span data-testid='label'>Go</span></button><div data-testid='overlay' class='lc-overlay'></div><button data-testid='flat'>x</button>";
    const btn = document.querySelector("[data-testid='go']")!;
    const label = document.querySelector("[data-testid='label']")!;
    const overlay = document.querySelector("[data-testid='overlay']")!;
    giveBox(btn, 10, 10, 40, 20);
    giveBox(document.querySelector("[data-testid='flat']")!, 0, 0, 0, 0);
    let clicked = 0;
    btn.addEventListener("click", () => (clicked += 1));
    const at = vi.fn((): Element | null => overlay);
    (document as { elementFromPoint?: unknown }).elementFromPoint = at;

    const covered = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document);
    expect(covered.error).toBe("OCCLUDED:[data-testid='go'] by div[data-testid=overlay]");
    expect(at).toHaveBeenCalledWith(30, 20);
    expect(clicked).toBe(0);

    at.mockImplementation(() => label);
    expect(runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, document).ok).toBe(true);
    expect(clicked).toBe(1);

    expect(runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='flat']" } }, document).error).toBe("NOT_VISIBLE:[data-testid='flat'] (no box)");
  });

  it("selects a Radix DropdownMenu item exactly once (S6)", () => {
    const onSelect = vi.fn();
    render(
      <DropdownMenu.Root>
        <DropdownMenu.Trigger data-testid="menu">Menu</DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content>
            <DropdownMenu.Item data-testid="one" onSelect={onSelect}>One</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>,
    );
    act(() => {
      runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='menu']" } }, document);
    });
    expect(document.querySelector("[data-testid='one']")).not.toBeNull();
    let r!: ReturnType<typeof runUiDriverCommand>;
    act(() => {
      r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='one']" } }, document);
    });
    expect(r.ok).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-testid='menu']")!.getAttribute("data-state")).toBe("closed");
  });
});
