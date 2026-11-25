// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";

const openUrl = vi.fn((_url: string) => Promise.resolve());
vi.mock("@/lib/tauri", () => ({ openUrl: (u: string) => openUrl(u) }));

import { Markdown, isExternalLink } from "../Markdown";

describe("links in a reply open in the default browser (owner s851)", () => {
  beforeEach(() => openUrl.mockClear());

  it("sends an https link to the backend instead of the webview", async () => {
    const { findByText } = render(<Markdown>{"See [the auth page](https://accounts.google.com/o/oauth2/v2/auth?x=1)."}</Markdown>);
    fireEvent.click(await findByText("the auth page"));
    expect(openUrl).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?x=1");
  });

  it("recognises only web and mail links", () => {
    expect(isExternalLink("https://a.b")).toBe(true);
    expect(isExternalLink("mailto:a@b.c")).toBe(true);
    expect(isExternalLink("file:///C:/x")).toBe(false);
    expect(isExternalLink("javascript:alert(1)")).toBe(false);
    expect(isExternalLink("src/App.tsx")).toBe(false);
  });
});
