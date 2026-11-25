// @vitest-environment jsdom
//
// s836 point 12 (owner, 16:09) — a long paste travels as a snippet FILE (T1402, unchanged) and
// RENDERS as its content: "Pasted text · N lines", folded, click to expand. The path never appears
// as text, exactly as with images in point 2.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import {
  countLines,
  isPasteSnippetPath,
  parsePasteSnippets,
  pasteChipLabel,
  pastePreview,
} from "@/lib/paste-snippet";

const FORTY_LINES = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileBase64: async () => ({ mime: "text/plain", data: b64(FORTY_LINES) }),
}));

import { PastedTextMessage, decodeBase64Utf8 } from "@/components/claude/messages/PastedTextMessage";

const SNIPPET = "/var/folders/xy/T/claude-launcher-snippets/paste-1789456-4021ch.txt";

afterEach(cleanup);

describe("recognising a snippet path (s836 point 12)", () => {
  it("matches what the launcher's own writer produces", () => {
    expect(isPasteSnippetPath(SNIPPET)).toBe(true);
    expect(isPasteSnippetPath("C:\\Temp\\claude-launcher-snippets\\paste-1-2ch.txt")).toBe(true);
  });

  it("never claims an unrelated text file", () => {
    expect(isPasteSnippetPath("/home/u/notes.txt")).toBe(false);
    expect(isPasteSnippetPath("/tmp/claude-launcher-snippets/other.txt")).toBe(false);
  });

  it("cuts the path out of the text and keeps the typed words", () => {
    const out = parsePasteSnippets(`look at this\n\n${SNIPPET}`);
    expect(out.paths).toEqual([SNIPPET]);
    expect(out.rest).toBe("look at this");
    expect(out.rest).not.toContain("claude-launcher-snippets");
  });

  it("a message with no snippet is untouched - a 3-line paste stays inline text", () => {
    const short = "one\ntwo\nthree";
    const out = parsePasteSnippets(short);
    expect(out.paths).toEqual([]);
    expect(out.rest).toBe(short);
  });
});

describe("the block renders the CONTENT, folded (s836 point 12)", () => {
  it("collapsed: the label with the line count and the first two lines", async () => {
    render(<PastedTextMessage path={SNIPPET} />);
    await waitFor(() =>
      expect(screen.getByTestId("pasted-text-toggle").textContent).toContain("Pasted text · 40 lines"),
    );
    const body = screen.getByTestId("pasted-text-body");
    expect(body.textContent).toBe("line 1\nline 2");
    expect(body.textContent).not.toContain("line 3");
    expect(document.body.textContent).not.toContain("claude-launcher-snippets");
  });

  it("a click opens the whole thing in a scroll box", async () => {
    render(<PastedTextMessage path={SNIPPET} />);
    await waitFor(() => expect(screen.getByTestId("pasted-text-body")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pasted-text-toggle"));
    const body = screen.getByTestId("pasted-text-body");
    expect(body.textContent).toContain("line 40");
    expect(body.style.overflowY).toBe("auto");
    expect(body.style.maxHeight).toBe("360px");
    expect(body.style.fontFamily).toContain("font-mono");
  });
});

describe("helpers", () => {
  it("label, preview, line count", () => {
    expect(pasteChipLabel(40)).toBe("Pasted text · 40 lines");
    expect(pasteChipLabel(1)).toBe("Pasted text · 1 line");
    expect(countLines("a\nb\nc")).toBe(3);
    expect(pastePreview("a\nb\nc", 2)).toBe("a\nb");
  });

  it("decodes UTF-8, so accented text is not mojibake", () => {
    expect(decodeBase64Utf8(b64("schöne Grüße aus Köln"))).toBe("schöne Grüße aus Köln");
  });
});
