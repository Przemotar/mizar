// @vitest-environment jsdom
//
// B409: the user bubble's fill is 99 % opaque, never 100 %. At device scale factor 1 Chromium keeps
// LCD text for a paint chunk whose text sits on a known-opaque background and refuses to merge that
// row into the composited scroller's contents layer; the row got its own layer and every row after
// it (overlapping it through T1827's overflow-clip-margin) got one too - 291 of 310 layers at four
// busy panes (scripts/perf/window.mjs PERFW_LAYERS=1; the mechanism in scripts/perf/layer-bisect.mjs).
// A fill 1 % short of opaque has no LCD text to protect: 35 layers.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { UserTextMessage } from "../claude/messages/UserTextMessage";

vi.mock("../claude/Markdown", () => ({ Markdown: ({ children }: { children: string }) => <div data-testid="md">{children}</div> }));

afterEach(cleanup);

const fill = (el: Element) => (el as HTMLElement).getAttribute("style") ?? "";

describe("B409: the user bubble never paints a fully opaque fill", () => {
  it("his bubble mixes the blue token 1 % towards transparent", () => {
    const { container } = render(<UserTextMessage text="do something" originLabel={null} />);
    const style = fill(container.firstChild as Element);
    expect(style).toMatch(/background:\s*color-mix\(in srgb, var\(--user-msg-bg, var\(--bg-elevated\)\) 99%, transparent\)/);
  });

  it("an injected strip does the same with its neutral fill", () => {
    const { container } = render(<UserTextMessage text="injected content" originLabel="injected context" />);
    const style = fill(container.firstChild as Element);
    expect(style).toMatch(/background:\s*color-mix\(in srgb, var\(--bg-elevated\) 99%, transparent\)/);
    expect(style).not.toContain("--user-msg-bg");
  });
});
