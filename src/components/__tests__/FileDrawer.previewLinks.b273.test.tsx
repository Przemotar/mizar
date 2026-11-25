// @vitest-environment jsdom
//
// B273 (audit 5): a link in a previewed .md file must not carry the whole app window to a remote
// page. A web or mail link goes to the browser through openUrl and the click's default (the
// navigation) is prevented; any other link keeps its default (the backend's navigation allow-list
// refuses it).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const openUrl = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  openUrl: (u: string) => openUrl(u),
}));

import { PreviewPane } from "../files/FileDrawer";

afterEach(() => {
  cleanup();
  openUrl.mockReset();
});

describe("B273 file drawer Markdown preview links", () => {
  it("opens a web link in the browser and never navigates the window", () => {
    openUrl.mockResolvedValue(undefined);
    render(<PreviewPane kind="markdown" body={"See [the site](https://example.com/page) and [mail](mailto:a@example.com)."} />);
    const web = screen.getByText("the site").closest("a")!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    fireEvent(web, click);
    expect(click.defaultPrevented).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("https://example.com/page");
    fireEvent.click(screen.getByText("mail"));
    expect(openUrl).toHaveBeenLastCalledWith("mailto:a@example.com");
  });

  it("leaves a non-web link to its default and does not hand it to the OS", () => {
    render(<PreviewPane kind="markdown" body={"[local](notes.md)"} />);
    fireEvent.click(screen.getByText("local"));
    expect(openUrl).not.toHaveBeenCalled();
  });
});
