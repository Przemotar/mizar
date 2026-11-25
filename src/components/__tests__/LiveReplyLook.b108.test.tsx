// @vitest-environment jsdom
//
// B108 (owner 2026-10-09, his screenshot next to Claude Code's terminal): a reply streamed in the
// middle of a turn showed with a dot, then turned into the message with the bar when its transcript
// row landed - Claude Code draws it the same in both moments. FAILS BEFORE: the fragment was a
// MessageRow with its bullet, outside the `lc-nc-msg` rule the landed prose stands behind.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LiveReplyFragment } from "../claude/LiveReplyFragment";
import { AssistantBlock } from "../claude/messages/AssistantBlock";

afterEach(cleanup);

const BULLET = "●";
const shape = (el: Element) => ({
  rule: el.classList.contains("lc-nc-msg"),
  bullet: (el.textContent ?? "").includes(BULLET),
  text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
});

describe("B108: the live reply looks like the reply it turns into", () => {
  it("both stand behind the same rule, with no bullet, and say the same words", () => {
    const text = "Next I take the action catalog, the reactions to a press, a turn and a slider.";
    const live = render(<LiveReplyFragment text={text} />).getByTestId("live-reply-fragment");
    const liveShape = shape(live);
    cleanup();
    const landed = render(
      <AssistantBlock block={{ type: "text", text }} isFirst={false} verbose={false} isTranscriptMode={false} />,
    ).getByTestId("nc-prose");
    const landedShape = shape(landed);
    expect(liveShape.rule).toBe(true);
    expect(liveShape.bullet).toBe(false);
    expect(liveShape.rule).toBe(landedShape.rule);
    expect(liveShape.bullet).toBe(landedShape.bullet);
    // the words, not the gutter: the landed message has its copy buttons, the streaming one does not
    expect(liveShape.text).toContain(text.slice(0, 40));
    expect(landedShape.text).toContain(text.slice(0, 40));
    expect(liveShape.text).not.toMatch(/MD|Txt/);
  });
});
