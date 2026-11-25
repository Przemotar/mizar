// @vitest-environment jsdom
//
// B266 (owner report 2026-10-21: "Open file does not work. I cannot zoom the picture"). The
// picture came from a builder's worktree that was removed after the read: the lightbox still
// showed it (its pixels came with the conversation) while Open file opened the file panel on a raw
// FILE_NOT_FOUND. And the lightbox had no zoom: a tall mockup shot fitted to the window was
// unreadable.
//
// Pinned here: a missing file says so in place of Open file; + / - / 0 zoom and fit; a click
// toggles fit and back; the wheel zooms about the cursor (the point under it stays put).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { ImageLightbox, panForZoomAt, LIGHTBOX_ZOOM_STEP } from "@/components/claude/messages/ImageLightbox";
import { __resetPathLinkCacheForTests } from "@/lib/path-link-check";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const images = [{ dataUrl: PNG, path: "/mock/alpha/.claude/worktrees/agent-1/shots/today-360.png", caption: "today-360.png" }];
const mount = () =>
  render(<ImageLightbox images={images} index={0} origin={null} onIndex={() => {}} onClose={() => {}} />);
const zoomOf = () => Number(screen.getByTestId("image-lightbox-full").dataset.zoom);

beforeEach(() => {
  __resetPathLinkCacheForTests();
  invoke.mockReset();
});
afterEach(cleanup);

describe("B266 a picture whose file is gone", () => {
  it("THE CASE: says the file is no longer on disk instead of offering Open file", async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "preview_path_exists" ? false : null));
    mount();
    await waitFor(() => expect(screen.getByTestId("image-lightbox-file-gone")).toBeTruthy());
    expect(screen.queryByTestId("image-lightbox-open-file")).toBeNull();
    expect(screen.getByTestId("image-lightbox-file-gone").textContent).toBe("File no longer on disk");
    expect(screen.getByTestId("image-lightbox-full")).toBeTruthy();
  });

  it("keeps Open file while the file is there", async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "preview_path_exists" ? true : null));
    mount();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("preview_path_exists", expect.objectContaining({ path: images[0].path })));
    expect(screen.getByTestId("image-lightbox-open-file")).toBeTruthy();
    expect(screen.queryByTestId("image-lightbox-file-gone")).toBeNull();
  });
});

describe("B266 zoom", () => {
  beforeEach(() => invoke.mockResolvedValue(true));

  it("opens fitted; + zooms in, - zooms out, 0 fits again", () => {
    mount();
    expect(zoomOf()).toBe(1);
    expect(screen.getByTestId("image-lightbox-zoom-level").textContent).toBe("Fit");
    fireEvent.keyDown(window, { key: "+" });
    expect(zoomOf()).toBeCloseTo(LIGHTBOX_ZOOM_STEP);
    fireEvent.keyDown(window, { key: "+" });
    expect(zoomOf()).toBeCloseTo(LIGHTBOX_ZOOM_STEP ** 2);
    fireEvent.keyDown(window, { key: "-" });
    expect(zoomOf()).toBeCloseTo(LIGHTBOX_ZOOM_STEP);
    fireEvent.keyDown(window, { key: "0" });
    expect(zoomOf()).toBe(1);
  });

  it("never zooms out past fit", () => {
    mount();
    fireEvent.keyDown(window, { key: "-" });
    expect(zoomOf()).toBe(1);
    expect((screen.getByTestId("image-lightbox-zoom-out") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a click on the picture zooms in, a second click fits", () => {
    mount();
    const full = screen.getByTestId("image-lightbox-full");
    fireEvent.click(full, { clientX: 100, clientY: 100 });
    expect(zoomOf()).toBeGreaterThan(1);
    fireEvent.click(full);
    expect(zoomOf()).toBe(1);
  });

  it("the wheel zooms in and out", () => {
    mount();
    fireEvent.wheel(screen.getByTestId("image-lightbox"), { deltaY: -100, clientX: 10, clientY: 10 });
    expect(zoomOf()).toBeCloseTo(LIGHTBOX_ZOOM_STEP);
    fireEvent.wheel(screen.getByTestId("image-lightbox"), { deltaY: 100, clientX: 10, clientY: 10 });
    expect(zoomOf()).toBe(1);
  });

  it("keeps the point under the cursor in place (pure)", () => {
    // centre (500, 400); a point 100 px right of the centre at zoom 1 sits at 600; zoom 2 about it
    const pan = panForZoomAt({ x: 0, y: 0 }, 1, 2, 600, 400, 500, 400);
    // the point's offset in the fitted picture is 100; after: 500 + pan.x + 100 * 2 must be 600
    expect(500 + pan.x + 100 * 2).toBe(600);
    expect(pan.y).toBe(0);
    expect(panForZoomAt({ x: 40, y: 10 }, 2, 1, 0, 0, 500, 400)).toEqual({ x: 0, y: 0 });
  });
});
