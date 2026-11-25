// CodeBlock — a code block with a Copy button (hover-reveal) + a language badge.
// P1.1 session 207 - Claude Desktop App rendering parity.
//
// Requirements (plan docs/superpowers/plans/2026-05-18-launcher-rendering-polish-desktop-parity.md Task 1):
// - Language badge top-left (uppercase, subtle pill)
// - Copy button top-right (always visible at 60 %, full on hover, navigator.clipboard, "Copied" feedback 2s)
// - Surface labels ("Copy" / "✓ Copied")
// - Dark/light theme aware: every colour is a token (T1843 H2), so the theme class switches it
// - Shared util `copyToClipboard` z lib/

import { Check } from "lucide-react";
import { useState, lazy, Suspense } from "react";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { useCopied } from "@/lib/use-copied";
import { BOX_DRAWING_RE, BOX_FONT } from "@/lib/box-drawing";

// s382 C4: Prism lazy — splits ~150KB gzip out of the entry chunk. Fallback = plain
// monospaced <pre> with the same code text, so nothing is lost while the chunk loads.
const HighlightedCode = lazy(() => import("./HighlightedCode"));

// B105: a block holding box-drawing characters is set in a frame-capable system monospace at the
// font's own line height, never wrapped (a wrapped row breaks the grid). The rule and the font live
// in `lib/box-drawing` (B348: a user bubble sets a typed table the same way).
export { BOX_DRAWING_RE };

/** Languages that mean "no language": the block is text to read and copy, so it wraps. */
const PLAIN_LANGUAGES = new Set(["text", "txt", "plain", "plaintext"]);

interface CodeBlockProps {
  language: string;
  code: string;
  dark: boolean;
}

export function CodeBlock({ language, code, dark }: CodeBlockProps) {
  const { copied, flash, swapClass } = useCopied();
  const [hovered, setHovered] = useState(false);

  const handleCopy = async () => {
    if (await copyToClipboard(code)) flash();
  };

  // T1859: a block without a language (or `text`) is prose the agent hands over to copy, so it
  // wraps in a plain <pre>. B267 (owner report 2026-10-21, a diff whose lines "run off to the right
  // forever and I cannot read them - should it wrap?"): a block with a language wraps too, keeping
  // its highlighting; it used to scroll sideways. Only a box-drawing table keeps its rows whole.
  const boxTable = BOX_DRAWING_RE.test(code);
  const plain = !language || PLAIN_LANGUAGES.has(language.toLowerCase());
  const wrap = !boxTable;
  // The Copy button is always visible now, so the first line always starts below it.
  const bodyPadding = "26px 12px 8px 12px";
  const bodyStyle = {
    borderRadius: 6,
    fontSize: 12,
    margin: 0,
    padding: bodyPadding,
    fontFamily: "var(--font-mono)",
    background: "var(--code-bg)",
    color: "var(--code-fg)",
    border: "1px solid var(--border)",
    maxWidth: "100%",
    boxSizing: "border-box" as const,
    overflowX: "auto" as const,
  };

  return (
    <div
      data-code-block=""
      data-language={language || undefined}
      data-wrap={wrap ? "true" : "false"}
      style={{ position: "relative", margin: "4px 0", minWidth: 0, maxWidth: "100%" }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* Language badge (top-left, always visible when a language is present) */}
      {language && (
        <div
          style={{
            position: "absolute",
            top: 6,
            left: 10,
            fontSize: 11,
            fontWeight: 500,
            textTransform: "uppercase",
            letterSpacing: 0.5,
            color: "var(--fg-muted)",
            padding: "2px 6px",
            background: "var(--code-bg)",
            borderRadius: 4,
            zIndex: 2,
            pointerEvents: "none",
            userSelect: "none",
            fontFamily: "var(--font-mono)",
          }}
        >
          {language}
        </div>
      )}

      {/* Copy button (top-right, hover-reveal, sticky while "copied") */}
      <button
        type="button"
        onClick={handleCopy}
        data-copied={copied || undefined}
        title={copied ? "Copied!" : "Copy code to clipboard"}
        style={{
          position: "absolute",
          top: 4,
          right: 4,
          fontSize: 11,
          padding: "4px 10px",
          background: "var(--bg-overlay)",
          color: copied ? "var(--lc-success)" : "var(--fg-secondary)",
          border: "1px solid var(--border-strong)",
          borderRadius: 4,
          cursor: "pointer",
          opacity: hovered || copied ? 1 : 0.6,
          transition: "opacity var(--motion-fast) ease, color var(--motion-fast) ease",
          zIndex: 2,
          fontFamily: "var(--font-body)",
          fontWeight: 510,
          lineHeight: 1.2,
        }}
      >
        <span key={copied ? "copied" : "copy"} className={swapClass} style={{ display: "inline-block" }}>
          {copied ? <><Check size={11} aria-hidden className="lc-copy-check" style={{ verticalAlign: "-1px", marginRight: 3 }} />Copied</> : "Copy"}
        </span>
      </button>

      {boxTable ? (
        <pre
          data-code-body=""
          data-box-drawing="true"
          style={{ ...bodyStyle, whiteSpace: "pre", fontFamily: BOX_FONT, lineHeight: "normal" }}
        >
          <code style={{ fontFamily: "inherit" }}>{code}</code>
        </pre>
      ) : plain ? (
        <pre data-code-body="" style={{ ...bodyStyle, whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.5 }}>
          <code>{code}</code>
        </pre>
      ) : (
        <Suspense
          fallback={
            <pre data-code-body="" style={{ ...bodyStyle, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              <code>{code}</code>
            </pre>
          }
        >
          <HighlightedCode
            language={language}
            code={code}
            dark={dark}
            customStyle={bodyStyle}
            preProps={{ "data-code-body": "" }}
            wrap
          />
        </Suspense>
      )}
    </div>
  );
}
