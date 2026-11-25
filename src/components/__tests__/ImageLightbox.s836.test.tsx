// @vitest-environment jsdom
//
// s836 point J (owner, 21:55) - "click the thumbnail -> a full-screen preview". The thumbnail in a
// message did not react to a click at all.
//
// Pinned here: the click opens a preview showing THE SAME image the thumbnail shows, Esc closes
// it, the arrows walk the images of that message, the backdrop is the owner's 0.75, the animation
// is his 180 ms out of the thumbnail's own box, and the image is fitted - never stretched.

import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import {
  ImageLightbox,
  LIGHTBOX_ANIM_MS,
  LIGHTBOX_OVERLAY_ALPHA,
} from "@/components/claude/messages/ImageLightbox";
import type { RenderedMessage } from "@/lib/claude-session";

const PNG_A =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_B =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const withImages = (n: number): RenderedMessage[] =>
  [
    {
      id: "u-1",
      role: "user",
      contentBlocks: [
        { type: "text", text: "look" },
        ...(n > 0
          ? [{ type: "image", dataUrl: PNG_A, path: "/tmp/shots/a.png", caption: "a.png" }]
          : []),
        ...(n > 1
          ? [{ type: "image", dataUrl: PNG_B, path: "/tmp/shots/b.png", caption: "b.png" }]
          : []),
      ],
      timestamp: 1,
      finalized: true,
    },
  ] as unknown as RenderedMessage[];

afterEach(cleanup);

describe("clicking a thumbnail", () => {
  it("THE CASE: a preview appears carrying the thumbnail's own src; Esc removes it", () => {
    render(<Messages messages={withImages(1)} />);
    const thumb = screen.getAllByTestId("image-thumb")[0] as HTMLImageElement;
    expect(screen.queryByTestId("image-lightbox")).toBeNull();
    fireEvent.click(thumb);
    const full = screen.getByTestId("image-lightbox-full") as HTMLImageElement;
    expect(full.getAttribute("src")).toBe(thumb.getAttribute("src"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("image-lightbox")).toBeNull();
  });

  it("T1827: the preview is a child of <body>, not of the conversation row (rows contain paint)", () => {
    const { container } = render(<Messages messages={withImages(1)} />);
    fireEvent.click(screen.getAllByTestId("image-thumb")[0]!);
    const box = screen.getByTestId("image-lightbox");
    expect(box.parentElement).toBe(document.body);
    expect(container.contains(box)).toBe(false);
  });

  it("a click on the backdrop closes it; a click on the image does not", () => {
    render(<Messages messages={withImages(1)} />);
    fireEvent.click(screen.getAllByTestId("image-thumb")[0]!);
    fireEvent.click(screen.getByTestId("image-lightbox-full"));
    expect(screen.getByTestId("image-lightbox")).toBeTruthy();
    fireEvent.click(screen.getByTestId("image-lightbox"));
    expect(screen.queryByTestId("image-lightbox")).toBeNull();
  });

  it("the arrows walk THIS message's images and wrap around", () => {
    render(<Messages messages={withImages(2)} />);
    fireEvent.click(screen.getAllByTestId("image-thumb")[0]!);
    expect(screen.getByTestId("image-lightbox-count").textContent).toBe("1 / 2");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("image-lightbox-count").textContent).toBe("2 / 2");
    expect((screen.getByTestId("image-lightbox-full") as HTMLImageElement).src).toBe(PNG_B);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("image-lightbox-count").textContent).toBe("1 / 2");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByTestId("image-lightbox-count").textContent).toBe("2 / 2");
  });

  it("a single image gets no arrows and no counter", () => {
    render(<Messages messages={withImages(1)} />);
    fireEvent.click(screen.getAllByTestId("image-thumb")[0]!);
    expect(screen.queryByTestId("image-lightbox-count")).toBeNull();
    expect(screen.queryByTestId("image-lightbox-next")).toBeNull();
    expect(screen.getByTestId("image-lightbox-open-file")).toBeTruthy();
  });

  it("'Open file' uses the existing file-preview path", () => {
    const seen: string[] = [];
    const onEvent = (e: Event) => seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("lc-open-file-preview", onEvent);
    render(<Messages messages={withImages(1)} />);
    fireEvent.click(screen.getAllByTestId("image-thumb")[0]!);
    fireEvent.click(screen.getByTestId("image-lightbox-open-file"));
    window.removeEventListener("lc-open-file-preview", onEvent);
    expect(seen).toEqual(["/tmp/shots/a.png"]);
  });
});

describe("the look the owner specified", () => {
  const images = [{ dataUrl: PNG_A, path: "/tmp/a.png", caption: "a" }];

  it("dimmed backdrop at 0.75 and a 180 ms transition out of the thumbnail's box", () => {
    render(
      <ImageLightbox
        images={images}
        index={0}
        origin={{ left: 100, top: 50, width: 96, height: 64 } as DOMRect}
        onIndex={() => {}}
        onClose={() => {}}
      />,
    );
    const backdrop = screen.getByTestId("image-lightbox");
    // B191: the backdrop is a token; its value (the owner's 75 %) lives in theme/tokens.css.
    expect(backdrop.style.background).toBe("var(--lightbox-scrim)");
    const tokens = readFileSync(join(__dirname, "..", "..", "theme", "tokens.css"), "utf8");
    expect(tokens).toContain(`--lightbox-scrim: rgba(0, 0, 0, ${LIGHTBOX_OVERLAY_ALPHA});`);
    const full = screen.getByTestId("image-lightbox-full");
    expect(full.style.transition).toContain(`${LIGHTBOX_ANIM_MS}ms`);
    // the first frame starts AT the thumbnail: translated and scaled down
    expect(full.style.transform).toContain("translate(");
    expect(full.style.transform).toContain("scale(");
  });

  it("is fitted to the window, never stretched", () => {
    render(
      <ImageLightbox images={images} index={0} origin={null} onIndex={() => {}} onClose={() => {}} />,
    );
    const full = screen.getByTestId("image-lightbox-full");
    expect(full.style.maxWidth).toBe("90vw");
    expect(full.style.maxHeight).toBe("84vh");
    expect(full.style.width).toBe("auto");
    expect(full.style.height).toBe("auto");
  });
});
