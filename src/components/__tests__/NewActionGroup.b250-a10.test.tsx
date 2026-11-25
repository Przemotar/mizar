// @vitest-environment jsdom
//
// B250 A10 (QA run C20, Claude Code 2.1.303): two pictures were read, one red, one blue; the group's
// header showed only the first (red) and the two Read rows had no picture, so the blue one was never
// on screen. Every picture now shows on the header (up to three, then "+N"), and each image read's
// row carries its own. B250 A17 (C15): the plan saved in Claude Code's plans folder opens from its row.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),

  readFileBase64: vi.fn().mockResolvedValue(null),
}));

import { NewActionGroup } from "@/components/conversation/NewConversation";
import type { GroupItem } from "@/lib/action-grouping";
import { PaneSessionContext } from "@/components/claude/pane-session-context";

const S = "s-b250-a10";
const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;

const read = (id: string, file: string, data: string) => ({
  kind: "tool" as const,
  msgId: "m",
  block: {
    type: "tool_use" as const,
    toolUseId: id,
    toolName: "Read",
    input: { file_path: `/mock/qa/C20/${file}` },
    result: { content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }], isError: false },
  },
});

afterEach(() => cleanup());

/** Open the group (it may start open: the mode's cardsOpen). */
function openGroup() {
  const h = screen.getByTestId("nc-group-header");
  if (h.getAttribute("aria-expanded") !== "true") fireEvent.click(h);
}

/** Fold the group: its header carries the pictures only then (audit pick 2, 2026-11-20). */
function foldGroup() {
  const h = screen.getByTestId("nc-group-header");
  if (h.getAttribute("aria-expanded") === "true") fireEvent.click(h);
}

describe("B250 A10 - every picture a group read shows", () => {
  it("the folded header shows both pictures, not only the first; open, only the rows carry them", () => {
    const items = [read("r1", "img.png", "UkVE"), read("r2", "img2.png", "QkxVRQ==")] as GroupItem[];
    render(inPane(<NewActionGroup items={items} />));
    openGroup();
    expect(screen.queryAllByTestId("nc-group-thumb")).toHaveLength(0);
    foldGroup();
    const srcs = screen.getAllByTestId("nc-group-thumb").map((i) => i.getAttribute("src"));
    expect(srcs).toEqual(["data:image/png;base64,UkVE", "data:image/png;base64,QkxVRQ=="]);
  });

  it("past three pictures the header says how many more", () => {
    const items = ["a", "b", "c", "d", "e"].map((x, i) => read(`r${i}`, `${x}.png`, btoa(x))) as GroupItem[];
    render(inPane(<NewActionGroup items={items} />));
    foldGroup();
    expect(screen.getAllByTestId("nc-group-thumb")).toHaveLength(3);
    expect(screen.getByTestId("nc-group-thumb-more").textContent).toBe("+2");
  });

  it("each image read's row carries its own picture, and a click on it opens the preview without folding the row", () => {
    const items = [read("r1", "img.png", "UkVE"), read("r2", "img2.png", "QkxVRQ==")] as GroupItem[];
    render(inPane(<NewActionGroup items={items} />));
    openGroup();
    const rows = screen.getAllByTestId("nc-row-thumb");
    expect(rows.map((i) => i.getAttribute("src"))).toEqual(["data:image/png;base64,UkVE", "data:image/png;base64,QkxVRQ=="]);
    const rowButton = rows[1]!.closest("button")!;
    expect(rowButton.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(rows[1]!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(rowButton.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("B250 A17 - the saved plan opens from its row", () => {
  it("names the plan and opens it in the file preview", () => {
    const plan = "/mock/u/.claude/plans/hazy-dancing-deer.md";
    const items = [
      {
        kind: "tool",
        msgId: "m",
        block: {
          type: "tool_use",
          toolUseId: "p1",
          toolName: "Write",
          input: { file_path: plan, content: "1. Create plan-out.txt" },
          result: { content: `File created successfully at: ${plan}`, isError: false },
        },
      },
    ] as GroupItem[];
    const seen: string[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("lc-open-file-preview", on);
    render(inPane(<NewActionGroup items={items} />));
    // B484: a one-step card is its row alone (no "Saved the plan" header above the same words).
    expect(screen.queryByTestId("nc-group-summary")).toBeNull();
    expect(screen.getByTestId("nc-action-row").textContent).toContain("Plan saved hazy-dancing-deer.md");
    fireEvent.click(screen.getByTestId("nc-open-plan"));
    window.removeEventListener("lc-open-file-preview", on);
    expect(seen).toEqual([plan]);
  });
});
