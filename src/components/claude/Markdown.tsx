// T328: Markdown for assistant text and thinking blocks (react-markdown with TUI-styled components).

import { Children, isValidElement, memo, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { stripPromptXMLTags } from "@/lib/strip-prompt-xml";
import { isDark } from "@/lib/claude-theme";
import { useThrottledText } from "@/lib/use-throttled-text";
import { openFilePreview } from "@/lib/file-preview-origin";
import { isPattern, openFolderFromLink, resolveBesideKind } from "@/lib/path-link-check";
import { openUrl } from "@/lib/tauri";
import { cachedMarkdownElement } from "@/lib/markdown-element-cache";
import { CodeBlock } from "./CodeBlock";
import { remarkTypedNumbers } from "@/lib/remark-typed-numbers";
import { remarkNoIndentedCode } from "@/lib/remark-no-indented-code";
import { nestedListStarts } from "@/lib/nested-list-start";

/** B46: the name the OS gives its file manager, for the folder link's tooltip. */
const FILE_MANAGER = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "Finder" : "Explorer";

interface Props {
  children: string;
  /** When true, render all text content as dim (used for thinking blocks). */
  dimColor?: boolean;
  /** T1760: keep `<system-reminder>` and friends VISIBLE: the stream strips prompt XML, a DEBUG
   *  reader exists to see it. */
  keepPromptTags?: boolean;
  /** B515: text someone TYPED (his bubble, another agent's message): each numbered item keeps the
   *  number written in front of it, as Claude Code shows it. */
  typedNumbers?: boolean;
  /** B591: his prompt - a line indented by four spaces is text, not an indented code block (only
   *  with `typedNumbers`). */
  typedPrompt?: boolean;
}

/** Does an inline-code string look like a path worth opening? Conservative (a false positive turns
 *  a token into a broken-looking link). "src/lib.rs", "library/patterns/" (trailing slash = folder);
 *  not URLs, whitespace or long blobs. */
function isLikelyPath(text: string): boolean {
  if (!text || text.length > 240) return false;
  // B273: a UNC / device path (`\\server\share`, `//server/share`) is never looked up: the backend
  // probe would open an SMB session (NTLM hash leak on render).
  if (/^\s*[\\/]{2}/.test(text)) return false;
  // B46: an ABSOLUTE path may hold spaces; it becomes a link only once the backend finds it.
  if (/\s/.test(text) && (!isAbsolutePathShape(text) || /[\r\n\t]/.test(text))) return false;
  // T1746: a PLACEHOLDER (`~/.claude/projects/<folder>/<uuid>`, a segment in <...> or an ellipsis)
  // describes a shape, not a file: no link.
  if (isPlaceholderPath(text)) return false;
  // B18: `screenshots/state-*` names a PATTERN of files, not one - never a link.
  if (isPattern(text)) return false;
  if (text.startsWith("http://") || text.startsWith("https://") || text.startsWith("mailto:"))
    return false;
  const trimmed = text.replace(/^[`'"]+|[`'"]+$/g, "");
  if (trimmed.length === 0) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return true;
  if (/\.[a-z0-9]{1,6}$/i.test(trimmed)) return true;
  return false;
}

/** `C:\…`, `C:/…`, `/…` or `~/…` (B273: no `\\server\…`). */
function isAbsolutePathShape(text: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\/|~\/)/.test(text);
}

/** A placeholder segment (`<...>`, "..." or U+2026) instead of a real name. Exported for the gate
 *  test; the code styling stays, only the LINK is withheld. */
export function isPlaceholderPath(text: string): boolean {
  return /<[^>]*>/.test(text) || text.includes("\u2026") || text.includes("...");
}

/** A trailing slash = a folder (opens in the file manager), else a file (the FileDrawer). */
function isFolderPath(text: string): boolean {
  return /[/\\]$/.test(text.replace(/^[`'"]+|[`'"]+$/g, ""));
}

// ---------------------------------------------------------------------------
// T1761: KaTeX is LOADED WHEN THERE IS MATH (it sat in the entry chunk and CSS of every launch),
// once for the app; until it arrives the text renders without it.

/** Conservative math detector: `$...$`, `$$...$$`, `\(...\)`, `\[...\]`. */
export function looksLikeMath(text: string): boolean {
  if (!text) return false;
  if (text.includes("\\(") || text.includes("\\[")) return true;
  // B460: Pandoc's rule for a single-dollar pair, so two amounts ("$36/h ... $40") are not a formula: no
  // space just inside either dollar, no digit after the closing one.
  return /\$\$[\s\S]*?\$\$|(?:^|[^\\$])\$(?=[^\s$])[^$\n]{0,199}(?<=\S)\$(?!\d)/.test(text);
}

// The plugin arrays react-markdown takes; typed structurally so no plugin type has to be imported
// statically (importing it is what this change removes).
type MathPlugins = { remark: unknown[]; remarkTyped: unknown[]; remarkPrompt: unknown[]; rehype: unknown[] };

// R06: ONE array per plugin set for the app: their identity is part of the parsed-tree cache key
// (src/lib/markdown-element-cache.ts). With math they carry remark-gfm too.
const REMARK_BASE: unknown[] = [remarkGfm];
const REMARK_TYPED: unknown[] = [remarkGfm, remarkTypedNumbers];
const REMARK_PROMPT: unknown[] = [remarkGfm, remarkTypedNumbers, remarkNoIndentedCode];
const REHYPE_NONE: unknown[] = [];

let mathPlugins: MathPlugins | null = null;
let mathLoading: Promise<MathPlugins> | null = null;
const mathWaiters = new Set<(p: MathPlugins) => void>();

function loadMathPlugins(): Promise<MathPlugins> {
  if (mathPlugins) return Promise.resolve(mathPlugins);
  if (!mathLoading) {
    mathLoading = Promise.all([
      import("remark-math"),
      import("rehype-katex"),
      // The stylesheet rides with the chunk instead of the entry CSS (it was `@import`ed in
      // styles.css, i.e. loaded by every window at boot).
      import("katex/dist/katex.min.css"),
    ]).then(([remark, rehype]) => {
      mathPlugins = {
        remark: [remarkGfm, remark.default],
        remarkTyped: [remarkGfm, remark.default, remarkTypedNumbers],
        remarkPrompt: [remarkGfm, remark.default, remarkTypedNumbers, remarkNoIndentedCode],
        rehype: [rehype.default],
      };
      for (const w of mathWaiters) w(mathPlugins);
      mathWaiters.clear();
      return mathPlugins;
    });
  }
  return mathLoading;
}

/** `null` until the chunk is in; components re-render when it lands. */
function useMathPlugins(needed: boolean): MathPlugins | null {
  const [plugins, setPlugins] = useState<MathPlugins | null>(mathPlugins);
  useEffect(() => {
    if (!needed || plugins) return;
    let alive = true;
    const onReady = (p: MathPlugins) => {
      if (alive) setPlugins(p);
    };
    mathWaiters.add(onReady);
    void loadMathPlugins().then(onReady);
    return () => {
      alive = false;
      mathWaiters.delete(onReady);
    };
  }, [needed, plugins]);
  return needed ? plugins : null;
}

/** B18: a path is plain code until the preview panel's lookup finds it, then a link. The wrapper is
 *  `display: contents`: it only gives the check a DOM position (which pane, so which session's folder). */
function VerifiedPath({
  path,
  folder,
  plain,
  link,
}: {
  path: string;
  folder: boolean;
  plain: ReactNode;
  /** B46: built once the backend says what the path names - a file or a folder. B502: `target` is
   *  what it opens (a bare name found in a folder named beside it). */
  link: (kind: "file" | "folder", target: string) => ReactNode;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [found, setFound] = useState<{ path: string; kind: "file" | "folder" } | null>(null);
  useEffect(() => {
    let alive = true;
    // B502: the paths beside this one (its paragraph, list item or cell) give a bare name its folder.
    const block = ref.current?.closest("p, li, td, th, blockquote");
    const beside = block
      ? [...block.querySelectorAll("code")].map((c) => c.textContent ?? "").filter((t) => t && t !== path)
      : [];
    void resolveBesideKind(path, folder, ref.current, beside).then((hit) => {
      if (alive) setFound(hit);
    });
    return () => {
      alive = false;
    };
  }, [path, folder]);
  return (
    <span ref={ref} style={{ display: "contents" }} data-path-check={found ? "found" : "unresolved"}>
      {found ? link(found.kind, found.path) : plain}
    </span>
  );
}

export const Markdown = memo(function Markdown({ children, dimColor, keepPromptTags, typedNumbers, typedPrompt }: Props) {
  const dark = isDark();
  // Streaming text is throttled to one render per 100 ms (a parse is 5-50 ms; 5-20 chunks/s).
  const throttled = useThrottledText(children, 100);
  const stripped = nestedListStarts(keepPromptTags ? throttled : stripPromptXMLTags(throttled));
  const hasMath = looksLikeMath(stripped);
  const math = useMathPlugins(hasMath);
  const opacity = dimColor ? 0.6 : 1;
  // T1882 / R06: the renderers are ONE object per theme for the app - new component TYPES per tick
  // remounted the whole message 10 times a second, and its identity is part of the cache key.
  const components = componentsForTheme(dark);
  const set = !typedNumbers ? "base" : typedPrompt ? "prompt" : "typed";
  const remarkPlugins = (
    math
      ? { base: math.remark, typed: math.remarkTyped, prompt: math.remarkPrompt }[set]
      : { base: REMARK_BASE, typed: REMARK_TYPED, prompt: REMARK_PROMPT }[set]
  ) as MarkdownPlugins;
  const rehypePlugins = (math ? math.rehype : REHYPE_NONE) as MarkdownPlugins;
  // T1882: a finished block keeps its element; only the growing one is parsed again. Display math may
  // span a blank line, so a message with math stays one block.
  const blocks = useMemo(() => (hasMath ? [stripped] : splitMarkdownBlocks(stripped)), [stripped, hasMath]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        fontSize: 14,
        lineHeight: 1.6,
        color: "var(--fg-primary)",
        opacity,
        fontFamily: "var(--font-body)",
        wordBreak: "break-word",
      }}
    >
      {blocks.map((block, i) => (
        <MarkdownBlock
          key={i}
          text={block}
          components={components}
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
        />
      ))}
    </div>
  );
});

type MarkdownPlugins = Parameters<typeof ReactMarkdown>[0]["remarkPlugins"];

/** One top-level block. Memoised on its text: the blocks before the streaming tail never change. */
const MarkdownBlock = memo(function MarkdownBlock({
  text,
  components,
  remarkPlugins,
  rehypePlugins,
}: {
  text: string;
  components: Components;
  remarkPlugins: MarkdownPlugins;
  rehypePlugins: MarkdownPlugins;
}) {
  // R06: the tree for this text is built once and handed back on later mounts of the same text and
  // config (src/lib/markdown-element-cache.ts).
  return (
    <>
      {cachedMarkdownElement(text, { components, remarkPlugins, rehypePlugins }, (t) =>
        ReactMarkdown({ children: t, remarkPlugins, rehypePlugins, components }),
      )}
    </>
  );
});

/**
 * T1882: split markdown into top-level blocks that render the SAME as the whole. A cut only at a
 * blank line outside a fence, and not before an indented line or a list item (a list with blank
 * lines is ONE list; cutting restarts its numbering). Text with link reference definitions or
 * footnotes is not split (they resolve across the whole text).
 */
export function splitMarkdownBlocks(text: string): string[] {
  if (/^ {0,3}\[[^\]]+\]:/m.test(text) || text.includes("[^")) return [text];
  const lines = text.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let blankBefore = false;
  for (const line of lines) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      const blank = line.trim() === "";
      if (!blank && blankBefore && current.length > 0 && !/^\s/.test(line) && !/^([-*+]|\d{1,9}[.)])(\s|$)/.test(line)) {
        blocks.push(current.join("\n"));
        current = [];
      }
      if (open) fence = open[1]!;
      blankBefore = blank;
    } else if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && line.trim() === open[1]) {
      fence = null;
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current.join("\n"));
  return blocks;
}

const componentsByTheme = new Map<boolean, Components>();

/** The element renderers for one theme: ONE object per theme for the whole app (R06). */
function componentsForTheme(dark: boolean): Components {
  let c = componentsByTheme.get(dark);
  if (!c) {
    c = markdownComponents(dark);
    componentsByTheme.set(dark, c);
  }
  return c;
}

/** The element renderers for one theme (built once per theme by `componentsForTheme`). */
function markdownComponents(dark: boolean): Components {
  return {
    h1: ({ children }) => (
      <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0, color: "var(--fg-primary)" }}>{children}</h1>
    ),
    h2: ({ children }) => (
      <h2 style={{ fontSize: 18, fontWeight: 600, margin: 0, color: "var(--fg-primary)" }}>{children}</h2>
    ),
    h3: ({ children }) => (
      <h3 style={{ fontSize: 16, fontWeight: 600, margin: 0, color: "var(--fg-primary)" }}>{children}</h3>
    ),
    h4: ({ children }) => (
      <h4 style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--fg-primary)" }}>{children}</h4>
    ),
    h5: ({ children }) => (
      <h5 style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--fg-primary)" }}>{children}</h5>
    ),
    h6: ({ children }) => (
      <h6 style={{ fontSize: 13, fontWeight: 600, margin: 0, color: "var(--fg-primary)" }}>{children}</h6>
    ),
    p: ({ children }) => <p style={{ margin: 0 }}>{children}</p>,
    ul: ({ children }) => (
      <ul style={{ margin: 0, paddingLeft: 22, listStyleType: "disc" }}>{children}</ul>
    ),
    // B51: keep the list's own first number - `4. Do it now` is item 4, not item 1.
    ol: ({ children, start }) => (
      <ol start={start} style={{ margin: 0, paddingLeft: 22, listStyleType: "decimal" }}>{children}</ol>
    ),
    // B515: `value` is set only on typed text (remarkTypedNumbers): the number he wrote.
    li: ({ children, value }) => <li value={value} style={{ margin: "2px 0" }}>{children}</li>,
    blockquote: ({ children }) => (
      <blockquote
        style={{
          margin: 0,
          padding: "4px 12px",
          borderLeft: "3px solid var(--border-strong)",
          color: "var(--fg-muted)",
          fontStyle: "italic",
        }}
      >
        {children}
      </blockquote>
    ),
    // T1859: a fenced block is recognised by its <pre> (react-markdown 10 passes no `inline`): a block
    // without a language fell into the inline path and clipped. Every fenced block is a CodeBlock.
    pre: ({ children }) => {
      const child = Children.toArray(children)[0];
      if (!isValidElement(child)) return <pre>{children}</pre>;
      const props = child.props as { className?: string; children?: ReactNode };
      const match = /language-(\S+)/.exec(props.className || "");
      const raw = Array.isArray(props.children)
        ? props.children.join("")
        : String(props.children ?? "");
      return (
        <CodeBlock
          language={match ? match[1] : ""}
          code={raw.replace(/\n$/, "")}
          dark={dark}
        />
      );
    },
    // Inline code only: fenced blocks are taken by `pre` above and never render this.
    code({ className, children, ...props }) {
      // T328: inline code that looks like a path is clickable. B46: a folder opens in the system file
      // manager.
      const text = typeof children === "string"
        ? children
        : Array.isArray(children) && children.every((c) => typeof c === "string")
          ? children.join("")
          : "";
      const plain = (
        <code
          className={className}
          style={{
            background: "var(--bg-elevated)",
            padding: "1px 6px",
            borderRadius: 3,
            fontFamily: "var(--font-mono)",
            fontSize: 12,
          }}
          {...props}
        >
          {children}
        </code>
      );
      if (text && isLikelyPath(text)) {
        const isFolder = isFolderPath(text);
        // s836 point 18: an inline element with a plain text node, not a <button> (a selection skips
        // button content, so copied sentences lost every path). B46: a folder opens in Explorer /
        // Finder.
        const open = (from: Element, kind: "file" | "folder", target: string) => {
          if (kind === "file") {
            // T1808: resolved in the session of the pane this link sits in.
            openFilePreview(target, from);
            return;
          }
          void openFolderFromLink(target, from);
        };
        const link = (kind: "file" | "folder", target: string) => (
          <code
            role="link"
            tabIndex={0}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              open(e.currentTarget, kind, target);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              open(e.currentTarget, kind, target);
            }}
            title={
              kind === "folder"
                ? `Open folder ${target} in ${FILE_MANAGER}`
                : `Open ${target} in the preview panel`
            }
            data-path-chip={text}
            data-path-kind={kind}
            style={{
              background: "var(--bg-elevated)",
              padding: "1px 6px",
              borderRadius: 3,
              fontFamily:
                "var(--font-mono)",
              fontSize: 12,
              border: "none",
              cursor: "pointer",
              color: "var(--fg-primary)",
              textDecoration: "underline",
              textDecorationStyle: "dotted",
              textUnderlineOffset: 2,
              // The whole point: the path is normal, selectable text.
              userSelect: "text",
              WebkitUserSelect: "text",
            }}
            {...props}
          >
            {children}
          </code>
        );
        return <VerifiedPath path={text} folder={isFolder} plain={plain} link={link} />;
      }
      return plain;
    },
    a: MarkdownLink,
    // s836 point 19: short columns broke mid-word ("Ti|me", "16:|10") under the container's
    // `word-break: break-word` and a `width: 100%` table. Cells wrap on WORDS, short cells not at
    // all, and a wide table scrolls horizontally.
    table: ({ children }) => (
      <div style={{ overflowX: "auto", maxWidth: "100%" }}>
        <table
          style={{
            borderCollapse: "collapse",
            fontSize: 13,
            tableLayout: "auto",
            width: "auto",
            minWidth: "100%",
            margin: 0,
          }}
        >
          {children}
        </table>
      </div>
    ),
    thead: ({ children }) => <thead>{children}</thead>,
    tbody: ({ children }) => <tbody>{children}</tbody>,
    tr: ({ children }) => (
      <tr style={{ borderBottom: "1px solid var(--border)" }}>{children}</tr>
    ),
    th: ({ children }) => (
      <th
        style={{
          padding: "6px 10px",
          textAlign: "left",
          fontWeight: 600,
          background: "var(--bg-elevated)",
          ...cellWrapStyle(children),
        }}
      >
        {children}
      </th>
    ),
    td: ({ children }) => (
      <td style={{ padding: "6px 10px", ...cellWrapStyle(children) }}>{children}</td>
    ),
    hr: () => (
      <hr style={{ border: "none", borderTop: "1px solid var(--border)", margin: "8px 0" }} />
    ),
    strong: ({ children }) => <strong style={{ fontWeight: 600 }}>{children}</strong>,
    em: ({ children }) => <em style={{ fontStyle: "italic" }}>{children}</em>,
    del: ({ children }) => <del style={{ textDecoration: "line-through", opacity: 0.7 }}>{children}</del>,
    input: ({ checked, type, ...props }) => {
      // GFM task list checkbox
      if (type === "checkbox") {
        return (
          <input
            type="checkbox"
            checked={checked}
            readOnly
            style={{ marginRight: 6 }}
            {...props}
          />
        );
      }
      return <input type={type} {...props} />;
    },
  };
}

/** s836 point 19: never mid-word, and a SHORT single-token cell ("Time", "16:10") does not wrap. */
const SHORT_CELL_CHARS = 12;

export function cellWrapStyle(children: unknown): React.CSSProperties {
  const text = plainText(children);
  const short = text.length > 0 && text.length <= SHORT_CELL_CHARS && !/\s/.test(text);
  return {
    wordBreak: "normal",
    overflowWrap: "normal",
    ...(short ? { whiteSpace: "nowrap" as const } : {}),
  };
}

/** The text of a cell, when it is plain text (the only case the nowrap rule applies to). */
function plainText(children: unknown): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children) && children.every((c) => typeof c === "string" || typeof c === "number")) {
    return children.join("");
  }
  return "";
}

/** A Markdown link. A webview link with target=_blank goes nowhere in Tauri, and a plain one would
 *  carry the whole window away: web and mail links go to the default browser through the backend
 *  (which re-checks the scheme). Shared by every Markdown surface (B273: the file drawer's preview). */
export function MarkdownLink({ href, children, ...props }: ComponentPropsWithoutRef<"a"> & ExtraProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: "var(--fg-primary)", textDecoration: "underline" }}
      {...props}
      onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
        if (href && isExternalLink(href)) {
          e.preventDefault();
          void openUrl(href).catch(() => {});
        }
      }}
    >
      {children}
    </a>
  );
}

/** http(s) and mailto links open in the user's browser; everything else keeps its default. */
export function isExternalLink(href: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(href.trim());
}
