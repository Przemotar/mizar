// B348 / B349 (b): a message body whose box-drawn tables (no code fence) are set on a grid - the
// B105 way: a frame-capable monospace at its own line height, never wrapped (a narrow card scrolls
// it sideways) - and whose prose around them stays Markdown. User bubbles and other agents' and
// sessions' messages share it.
import { Markdown } from "../Markdown";
import { withHardBreaks } from "@/lib/hard-breaks";
import { BOX_FONT, splitBoxRuns } from "@/lib/box-drawing";

export function BoxAwareMarkdown({
  text,
  boxTestId,
  prompt,
}: {
  text: string;
  boxTestId: string;
  /** B591: his own prompt - four leading spaces never make it code. */
  prompt?: boolean;
}) {
  return (
    <div>
      {splitBoxRuns(text).map((seg, i) =>
        seg.kind === "box" ? (
          <pre
            key={i}
            data-box-drawing="true"
            data-testid={boxTestId}
            style={{
              margin: "4px 0",
              padding: 0,
              fontSize: 12,
              fontFamily: BOX_FONT,
              lineHeight: "normal",
              whiteSpace: "pre",
              overflowX: "auto",
              maxWidth: "100%",
              background: "transparent",
              color: "inherit",
            }}
          >
            {seg.text}
          </pre>
        ) : seg.text.trim() ? (
          <Markdown key={i} typedNumbers typedPrompt={prompt}>{withHardBreaks(seg.text, { typed: prompt })}</Markdown>
        ) : null,
      )}
    </div>
  );
}
