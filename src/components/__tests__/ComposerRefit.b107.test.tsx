// @vitest-environment jsdom
//
// B107 (owner 2026-10-09, screenshot): he typed a long message, a question card arrived and went -
// and the input box came back one line tall with the whole message inside. The card replaces the
// composer, so the textarea is unmounted and a NEW one mounts with the same text; the auto-grow
// effect was keyed on the text alone and never measured the new box. FAILS BEFORE: the remounted
// box had no height at all.
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { useAutoGrow } from "@/components/pane-input/use-composer-effects";

afterEach(cleanup);

function Composer({ text, locked }: { text: string; locked: boolean }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useAutoGrow(ref, text, locked);
  return locked ? <div>question card</div> : <textarea data-testid="box" ref={ref} value={text} readOnly />;
}

describe("B107: the composer fits its text again after a question card", () => {
  it("a box that mounts again after the card is measured, with the text it holds", () => {
    const proto = HTMLTextAreaElement.prototype;
    const before = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => 120 });
    try {
      const text = "line one\nline two\nline three\nline four\nline five";
      const { rerender } = render(<Composer text={text} locked={false} />);
      expect(screen.getByTestId("box").style.height).toBe("120px");
      rerender(<Composer text={text} locked />);
      rerender(<Composer text={text} locked={false} />);
      expect(screen.getByTestId("box").style.height).toBe("120px");
    } finally {
      if (before) Object.defineProperty(proto, "scrollHeight", before);
      else delete (proto as { scrollHeight?: number }).scrollHeight;
    }
  });
});
