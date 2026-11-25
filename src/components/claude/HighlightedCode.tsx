// HighlightedCode - the ONLY module that imports the highlighter (refractor, Prism's grammars, ~150KB
// gzip). CodeBlock imports THIS file via React.lazy, so the grammars code-split out of the entry
// chunk (s382 C4).
//
// B625 (MEASURED 2026-11-25, the reference load with answers holding a 24-line block, 8 panes, x1:
// the main thread at 600-990 ms/s, the top self time react-syntax-highlighter's per-token React
// elements - `createElement`, an inline style object merged per token, `setValueForStyle`): a block
// is highlighted ONCE into an HTML string of `<span class="token ...">` with every character escaped,
// kept in a small cache by language and text (a row the list mounts again, or a second pane showing
// the same block, costs a lookup), and set as the code element's content in one go. The colours are
// CSS rules on the token classes (styles.css `.lc-hl`), all `--code-*` roles (T1843 H2), so the
// theme switches with no re-render, as before.
import type { CSSProperties } from "react";
import { refractor } from "refractor/all";

export interface HighlightedCodeProps {
  language: string;
  code: string;
  /** Kept for callers; the token theme no longer needs it. */
  dark?: boolean;
  customStyle?: CSSProperties;
  /** Extra attributes for the outer block element. */
  preProps?: Record<string, string>;
  /** B267: long lines wrap (a long token breaks anywhere) instead of scrolling sideways. */
  wrap?: boolean;
}

const base: CSSProperties = {
  color: "var(--code-fg)",
  fontFamily: "var(--font-mono)",
  fontSize: "inherit",
  textAlign: "left",
  whiteSpace: "pre",
  wordSpacing: "normal",
  wordBreak: "normal",
  lineHeight: 1.5,
  tabSize: 2,
  hyphens: "none",
};

type HastNode = { type: string; value?: string; tagName?: string; properties?: { className?: string[] }; children?: HastNode[] };

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function toHtml(nodes: HastNode[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += escape(n.value ?? "");
    else if (n.type === "element") {
      // refractor's class names are Prism's token words; anything else is left out of the attribute
      const cls = (n.properties?.className ?? []).filter((c) => /^[\w-]+$/.test(c)).join(" ");
      out += `<span${cls ? ` class="${cls}"` : ""}>${toHtml(n.children ?? [])}</span>`;
    } else if (n.children) out += toHtml(n.children);
  }
  return out;
}

const CACHE_MAX = 200;
const cache = new Map<string, string>();

/** The block's HTML: highlighted when the language is known, else the escaped text. Cached. */
export function highlightHtml(code: string, language: string): string {
  const key = `${language}\u0000${code}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit); // the most recent last: the oldest is the first dropped
    return hit;
  }
  let html: string;
  try {
    html = language && refractor.registered(language) ? toHtml(refractor.highlight(code, language).children as HastNode[]) : escape(code);
  } catch {
    html = escape(code);
  }
  cache.set(key, html);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return html;
}

export default function HighlightedCode({ language, code, customStyle, preProps, wrap }: HighlightedCodeProps) {
  return (
    <div className="lc-hl" style={{ ...base, ...customStyle }} {...preProps}>
      <code
        className={language ? `language-${language}` : undefined}
        style={wrap ? { ...base, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : base}
        dangerouslySetInnerHTML={{ __html: highlightHtml(code, language) }}
      />
    </div>
  );
}
