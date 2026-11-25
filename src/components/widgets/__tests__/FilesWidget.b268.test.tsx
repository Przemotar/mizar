// @vitest-environment jsdom
// B268: a click on a file in the Files side panel opened nothing - FilesWidget never got an opener,
// so the tree was look-only. A file now opens in THIS pane's preview; a folder still toggles.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";

const tree = {
  name: "",
  path: "",
  is_dir: true,
  children: [
    { name: "src", path: "src", is_dir: true, children: null },
    { name: "README.md", path: "README.md", is_dir: false },
  ],
};
const readFileTree = vi.fn((_agent: string, sub?: string) =>
  Promise.resolve(sub === "src" ? { name: "src", path: "src", is_dir: true, children: [{ name: "main.ts", path: "src/main.ts", is_dir: false }] } : tree),
);
vi.mock("@/lib/tauri", () => ({
  readFileTree: (a: string, s?: string) => readFileTree(a, s),
  gitStatus: () => Promise.resolve({ branch: "main", clean: true, entries: [] }),
}));

import { FilesWidget } from "../FilesWidget";
import type { Tab } from "@/stores/tabsStore";

const tab = { tabId: "tab-beta", agentId: "beta" } as Tab;

describe("B268: the Files panel opens a clicked file in its pane's preview", () => {
  const seen: unknown[] = [];
  const onEvent = (e: Event) => seen.push((e as CustomEvent).detail);
  beforeEach(() => {
    seen.length = 0;
    window.addEventListener("lc-open-file-preview", onEvent);
  });
  afterEach(() => {
    window.removeEventListener("lc-open-file-preview", onEvent);
    cleanup();
  });

  it("a file click asks for the preview in this pane (by tab id)", async () => {
    const { findByText } = render(<FilesWidget tab={tab} />);
    fireEvent.click(await findByText("README.md"));
    expect(seen).toEqual([{ path: "README.md", tabId: "tab-beta" }]);
  });

  it("a folder click toggles the folder and opens no preview", async () => {
    const { findByText } = render(<FilesWidget tab={tab} />);
    fireEvent.click(await findByText("src"));
    expect(await findByText("main.ts")).toBeTruthy();
    expect(seen).toEqual([]);
    fireEvent.click(await findByText("main.ts"));
    expect(seen).toEqual([{ path: "src/main.ts", tabId: "tab-beta" }]);
  });

  it("the rows are buttons, so Enter on a focused file row opens it too", async () => {
    const { findByText } = render(<FilesWidget tab={tab} />);
    const row = (await findByText("README.md")).closest("button");
    expect(row?.tagName).toBe("BUTTON");
    expect(row?.getAttribute("type")).toBe("button");
  });
});
