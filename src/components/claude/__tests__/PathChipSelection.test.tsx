// @vitest-environment jsdom
//
// s836 point 18 (owner) — copying a sentence full of path chips lost every path:
// "Remove/archive `.junie`, `.codex`, `.ai` ... keep `git-safety.sh` ... in
// `.claude/settings.json`" came out as "Remove/archive , , , ... keep  and wire it into ."
// The chip was a <button>, and a browser skips button content when a selection is dragged across
// a paragraph. It is an inline element with a plain text node now.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

// B18: a path is a link only once the backend finds it. Here every path exists except `gone.md`.
const exists = vi.fn(async (_cmd: string, args: { path: string }) => args.path !== "gone.md");
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { path: string }) => (cmd === "preview_path_exists" ? exists(cmd, args) : Promise.resolve(null)),
}));

import { Markdown } from "@/components/claude/Markdown";
import { __resetPathLinkCacheForTests } from "@/lib/path-link-check";

beforeEach(() => {
  __resetPathLinkCacheForTests();
  exists.mockClear();
});
afterEach(cleanup);

const SENTENCE =
  "Remove `.junie/config.yaml`, keep `scripts/git-safety.sh` and wire it into `.claude/settings.json`.";

describe("path chips are selectable text (s836 point 18)", () => {
  it("renders the chips as INLINE elements, never as buttons", async () => {
    const { container } = render(<Markdown>{SENTENCE}</Markdown>);
    await waitFor(() => expect(container.querySelectorAll("[data-path-chip]")).toHaveLength(3));
    const chips = container.querySelectorAll("[data-path-chip]");
    chips.forEach((c) => {
      expect(c.tagName.toLowerCase()).not.toBe("button");
      expect(c.getAttribute("role")).toBe("link");
      expect((c as HTMLElement).style.userSelect).toBe("text");
    });
  });

  it("a selection across the sentence carries all three paths verbatim", () => {
    const { container } = render(<Markdown>{SENTENCE}</Markdown>);
    const para = container.querySelector("p") ?? container;
    const range = document.createRange();
    range.selectNodeContents(para);
    const selected = range.toString();
    expect(selected).toContain(".junie/config.yaml");
    expect(selected).toContain("scripts/git-safety.sh");
    expect(selected).toContain(".claude/settings.json");
  });

  it("the chip still opens the file on click", async () => {
    const seen: string[] = [];
    const onOpen = (e: Event) =>
      seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("lc-open-file-preview", onOpen);
    const { container } = render(<Markdown>{SENTENCE}</Markdown>);
    await waitFor(() => expect(container.querySelectorAll("[data-path-chip]")).toHaveLength(3));
    (screen.getByText(".claude/settings.json") as HTMLElement).click();
    window.removeEventListener("lc-open-file-preview", onOpen);
    expect(seen).toEqual([".claude/settings.json"]);
  });
});

// B18 (owner report 2026-09-29): a link must show what it points to; what points nowhere is text.
describe("B18 - only a path the preview can open is a link", () => {
  it("a file that is not there stays plain code, and clicking it opens nothing", async () => {
    const seen: string[] = [];
    const onOpen = (e: Event) => seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("lc-open-file-preview", onOpen);
    const { container } = render(<Markdown>{"Read `gone.md` and `notes.md`."}</Markdown>);
    await waitFor(() => expect(container.querySelectorAll("[data-path-chip]")).toHaveLength(1));
    expect(container.querySelector("[data-path-chip]")!.textContent).toBe("notes.md");
    (screen.getByText("gone.md") as HTMLElement).click();
    window.removeEventListener("lc-open-file-preview", onOpen);
    expect(seen).toEqual([]);
  });

  it("a glob is never a link and is not even looked up", async () => {
    const { container } = render(<Markdown>{"copied to `screenshots/state-*` and `src/**/*.ts`"}</Markdown>);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelectorAll("[data-path-chip]")).toHaveLength(0);
    expect(exists).not.toHaveBeenCalled();
  });
});
