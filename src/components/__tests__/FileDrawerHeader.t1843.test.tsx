// @vitest-environment jsdom
//
// T1843 visual audit H4 (s850): the file drawer header in ONE row wrapped its eyebrow one word per
// line over the Edit tab and cut the file name to "p…". Two rows now: where + what (a path that
// truncates in the middle, file name intact), then the view tabs and the actions.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFilePreview: () => Promise.resolve({ contents: "x = 1\n", path: "/work/api/src/pricing.py", root: "session cwd" }),
  readFileBase64: vi.fn(),
  writeFile: vi.fn(),
  openInDefaultApp: vi.fn(),
}));

import { FileDrawer, MiddleTruncatedPath } from "../files/FileDrawer";

// B171 3a: the drawer's look moved from inline styles to shell.css classes; the rules are read there.
const shell = readFileSync(join(__dirname, "..", "..", "shell.css"), "utf8");
const rule = (sel: string) => {
  const i = shell.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThanOrEqual(0);
  return shell.slice(i, shell.indexOf("}", i));
};

afterEach(cleanup);

describe("T1843 H4 - the file drawer header", () => {
  it("is two rows: the path + close on top, the view tabs + open on the second", async () => {
    render(<FileDrawer agentId="api" subPath="src/deeply/nested/pricing.py" onClose={() => {}} />);
    const row1 = await screen.findByTestId("file-drawer-head-row1");
    const row2 = screen.getByTestId("file-drawer-head-row2");
    expect(row1.contains(screen.getByTestId("file-drawer-path"))).toBe(true);
    expect(row1.querySelector("[title='Close (no save)']")).toBeTruthy();
    expect(row2.contains(screen.getByTestId("file-open-default"))).toBe(true);
    expect(row2.querySelector("[aria-label='File view']")).toBeTruthy();
    // The eyebrow never wraps.
    const eyebrow = row1.querySelector(".label-eyebrow") as HTMLElement;
    expect(eyebrow.classList.contains("lc-fd-eyebrow")).toBe(true);
    expect(rule(".lc-fd-eyebrow")).toContain("white-space: nowrap");
  });

  it("keeps the file name whole and lets the folders give way, full path in the tooltip", () => {
    render(<MiddleTruncatedPath path="src/deeply/nested/pricing.py" />);
    const path = screen.getByTestId("file-drawer-path");
    expect(path.getAttribute("title")).toBe("src/deeply/nested/pricing.py");
    const name = screen.getByTestId("file-drawer-name");
    expect(name.textContent).toBe("pricing.py");
    expect(name.parentElement?.className).toBe("lc-fd-path");
    expect(rule(".lc-fd-path > .name")).toContain("flex-shrink: 0");
    expect(path.textContent).toBe("src/deeply/nested/pricing.py");
  });

  it("splits a Windows path at the backslash too", () => {
    render(<MiddleTruncatedPath path={"C:\\demo\\api\\pricing.py"} />);
    expect(screen.getByTestId("file-drawer-name").textContent).toBe("pricing.py");
  });
});
