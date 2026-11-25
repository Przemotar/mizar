// @vitest-environment jsdom
//
// T1863: reordering 16+ projects one arrow press at a time was slow. A row is dragged by its grip
// to a new place; a drop indicator shows where it lands; the saved order is exactly what the
// equivalent arrow presses produce. Arrows stay (keyboard path); hidden projects drag too.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({
  updateProject: vi.fn(async () => {}),
  removeProject: vi.fn(async () => {}),
}));

import { ProjectSettingsDialog } from "../modals/ProjectSettingsDialog";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { dropInOrder, moveInOrder, dropGap } from "@/lib/project-prefs";

const ids = ["a", "b", "c", "d"];
const ROW_H = 40;

beforeEach(() => {
  useAgentsStore.setState({
    agents: ids.map((id) => ({ id, label: id, working_dir: `/p/${id}`, user_added: true })),
  } as never);
  useProjectPrefsStore.setState({ order: [], hidden: ["c"], colors: {} } as never);
  // jsdom has no layout: row i occupies [i*40, i*40+40).
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const id = this.dataset.projectRow;
    const i = id ? useAgentsStore.getState().agents.findIndex((a) => a.id === id) : 0;
    const top = id ? i * ROW_H : 0;
    return { top, bottom: top + ROW_H, height: ROW_H, left: 0, right: 500, width: 500, x: 0, y: top, toJSON() {} } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The order the arrows give for moving `id` from index i to final index j. */
function byArrows(id: string, j: number): string[] {
  let order: string[] = [];
  const from = ids.indexOf(id);
  const dir = j > from ? "down" : "up";
  for (let k = 0; k < Math.abs(j - from); k++) order = moveInOrder(ids, order, id, dir)!;
  return order;
}

describe("dropInOrder (pure)", () => {
  it("dropping row i into every gap equals the arrow presses", () => {
    for (const id of ids) {
      const from = ids.indexOf(id);
      for (let gap = 0; gap <= ids.length; gap++) {
        const finalIndex = gap > from ? gap - 1 : gap;
        const dropped = dropInOrder(ids, [], id, gap);
        if (finalIndex === from) expect(dropped).toBeNull();
        else expect(dropped).toEqual(byArrows(id, finalIndex));
      }
    }
  });

  it("the gap under the pointer is the number of row middles above it", () => {
    const mids = [20, 60, 100, 140];
    expect(dropGap(mids, 5)).toBe(0);
    expect(dropGap(mids, 70)).toBe(2);
    expect(dropGap(mids, 500)).toBe(4);
  });
});

describe("ProjectSettingsDialog drag to reorder", () => {
  it("drags a row by its grip, shows the drop indicator, saves the arrow-equivalent order", () => {
    render(<ProjectSettingsDialog onClose={() => {}} configColors={{}} />);
    const grips = screen.getAllByTitle("Drag to reorder");
    expect(grips).toHaveLength(4);
    fireEvent.pointerDown(grips[0]!, { clientY: 20, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientY: 125, pointerId: 1 });
    expect(screen.getByTestId("project-drop-indicator")).toBeTruthy();
    fireEvent.pointerUp(window, { clientY: 125, pointerId: 1 });
    expect(screen.queryByTestId("project-drop-indicator")).toBeNull();
    expect(useProjectPrefsStore.getState().order).toEqual(byArrows("a", 2));
  });

  it("a hidden project can be dragged too, and the arrow keys on a grip still move it", () => {
    render(<ProjectSettingsDialog onClose={() => {}} configColors={{}} />);
    const grips = screen.getAllByTitle("Drag to reorder");
    fireEvent.pointerDown(grips[2]!, { clientY: 100, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientY: 5, pointerId: 1 });
    fireEvent.pointerUp(window, { clientY: 5, pointerId: 1 });
    expect(useProjectPrefsStore.getState().order).toEqual(byArrows("c", 0));
    fireEvent.keyDown(screen.getAllByTitle("Drag to reorder")[0]!, { key: "ArrowDown" });
    expect(useProjectPrefsStore.getState().order.slice(0, 2)).toEqual(["a", "c"]);
  });

  // B177 (owner 2026-10-13): "no arrows in Projects - only dragging by the grip".
  it("shows no reorder arrow buttons", () => {
    render(<ProjectSettingsDialog onClose={() => {}} configColors={{}} />);
    expect(screen.queryByTitle("Move up")).toBeNull();
    expect(screen.queryByTitle("Move down")).toBeNull();
  });
});
