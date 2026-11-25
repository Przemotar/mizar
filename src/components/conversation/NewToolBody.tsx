// T1876 - what an action row of the New style shows when it is opened.
//
// Item 1 (owner s851 09:53): a result that carries an image shows the image - a thumbnail (click =
// full size) and its size - never the base64 JSON. A Read of an image file whose result carries no
// bytes reads the file from disk, the way an attached screenshot does.
//
// Item 2c/2d (owner s851 09:57, the mock v8): ONE box style for every tool - mono text in a thin
// frame - and the diff box: path header with +N -M, old / new line-number columns, full-width
// red / green rows with a -/+ marker, unchanged context collapsed, "... N more hunks · show all".
// Before this the opened row was the Classic tool widget, so every tool looked different and the
// diff was Classic's viewer inside a New row. The subagent dispatch and the question keep their
// widgets: the worker link and the answered choices are controls, not text.

import { useMemo, useState } from "react";
import type { ToolBlock } from "@/lib/conversation-new";
import { actionKind, isMcpTool, mcpArgs, resultText } from "@/lib/conversation-new";
import { resultImages } from "@/lib/tool-result-images";
import { collapseContext, fileDiffOf, hunksFromPatch, visibleDiff, type DiffItem, type DiffRow, type FileDiff } from "@/lib/new-diff";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { getDisplayPath } from "@/lib/display-path";
import { ToolWidget } from "../claude/ToolWidget";
import { ToolOutputExpandedContext } from "../claude/tools/tool-output-context";
import type { LightboxImage } from "../claude/messages/ImageLightbox";
import { ImageStrip, imagesSizeLine, stripOf } from "../claude/tools/ToolResultImages";
import { useSessionCwd } from "../claude/pane-session-context";

// ---------------------------------------------------------------------------
// The diff box
// ---------------------------------------------------------------------------

function DiffLine({ item }: { item: DiffItem }) {
  if (item.t === "gap") {
    return (
      <div className="lc-nc-dl gap" data-testid="nc-diff-gap">
        <span className="n" />
        <span className="n" />
        <span className="x">... {item.count} unchanged {item.count === 1 ? "line" : "lines"}</span>
      </div>
    );
  }
  const cls = item.t === "add" ? " a" : item.t === "del" ? " d" : "";
  const marker = item.t === "add" ? "+" : item.t === "del" ? "-" : " ";
  return (
    <div className={`lc-nc-dl${cls}`} data-testid="nc-diff-line" data-kind={item.t}>
      <span className="n">{item.old ?? ""}</span>
      <span className="n">{item.new ?? ""}</span>
      <span className="x">
        <span className="m">{marker}</span>
        {item.text}
      </span>
    </div>
  );
}

/** One row of the side-by-side view: the old line on the left, the new one on the right. */
type SplitRow =
  | { t: "gap"; count: number }
  | { t: "pair"; left: DiffRow | null; right: DiffRow | null };

/**
 * T1876 follow-up (mock v8 "obok siebie"): a hunk as side-by-side rows. Context sits on both
 * sides; a run of removed lines followed by a run of added ones is zipped line by line, and the
 * shorter side is padded with empty cells so the two columns stay aligned.
 */
export function splitRows(hunk: readonly DiffItem[]): SplitRow[] {
  const out: SplitRow[] = [];
  let dels: DiffRow[] = [];
  let adds: DiffRow[] = [];
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) out.push({ t: "pair", left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const it of hunk) {
    if (it.t === "gap") {
      flush();
      out.push({ t: "gap", count: it.count });
    } else if (it.t === "del") {
      if (adds.length > 0) flush();
      dels.push(it);
    } else if (it.t === "add") {
      adds.push(it);
    } else {
      flush();
      out.push({ t: "pair", left: it, right: it });
    }
  }
  flush();
  return out;
}

function SplitLine({ row }: { row: SplitRow }) {
  if (row.t === "gap") {
    return (
      <div className="lc-nc-sl gap" data-testid="nc-diff-gap">
        <span className="x">... {row.count} unchanged {row.count === 1 ? "line" : "lines"}</span>
      </div>
    );
  }
  const side = (r: DiffRow | null, which: "old" | "new") => {
    const cls = !r ? " e" : r.t === "del" ? " d" : r.t === "add" ? " a" : "";
    return (
      <>
        <span className={`n${cls}${which === "new" ? " r" : ""}`}>{r ? (which === "old" ? r.old : r.new) ?? "" : ""}</span>
        <span className={`x${cls}`}>{r ? r.text : ""}</span>
      </>
    );
  };
  return (
    <div className="lc-nc-sl" data-testid="nc-diff-split-line">
      {side(row.left, "old")}
      {side(row.right, "new")}
    </div>
  );
}

/** B430: `full` = every hunk at once (the Changes view draws a whole file, no "show all"). */
export function NewDiffBox({ diff, full = false }: { diff: FileDiff; full?: boolean }) {
  const cwd = useSessionCwd();
  const [showAll, setShowAll] = useState(full);
  const layout = useMessageStyleStore((s) => s.diffLayout);
  const setLayout = useMessageStyleStore((s) => s.setDiffLayout);
  const { items, hiddenHunks, hiddenRows } = useMemo(() => visibleDiff(diff, showAll), [diff, showAll]);
  const more = [
    hiddenHunks > 0 ? `${hiddenHunks} more ${hiddenHunks === 1 ? "hunk" : "hunks"}` : "",
    hiddenRows > 0 ? `${hiddenRows} more ${hiddenRows === 1 ? "line" : "lines"}` : "",
  ].filter(Boolean);
  return (
    <div className="lc-nc-diff" data-testid="nc-diff" data-layout={layout}>
      <div className="lc-nc-dh" title={diff.path}>
        <span className="p">{getDisplayPath(diff.path, cwd)}</span>
        <span className="lc-nc-sp" />
        {diff.added > 0 && <span className="lc-nc-add">+{diff.added}</span>}
        {diff.removed > 0 && <span className="lc-nc-del">-{diff.removed}</span>}
        <span className="lc-seg lc-nc-diff-seg" role="group" aria-label="Diff layout">
          <button type="button" aria-pressed={layout === "unified"} data-testid="nc-diff-unified" title="One column: removed lines above added ones" onClick={() => setLayout("unified")}>
            Unified
          </button>
          <button type="button" aria-pressed={layout === "split"} data-testid="nc-diff-split" title="Two columns: the old file on the left, the new one on the right" onClick={() => setLayout("split")}>
            Split
          </button>
        </span>
      </div>
      {items.map((hunk, h) => (
        <div key={h} className={h > 0 ? "lc-nc-hunk next" : "lc-nc-hunk"}>
          {layout === "split"
            ? splitRows(hunk).map((r, i) => <SplitLine key={i} row={r} />)
            : hunk.map((it, i) => <DiffLine key={i} item={it} />)}
        </div>
      ))}
      {more.length > 0 && (
        <button type="button" className="lc-nc-dh foot" data-testid="nc-diff-more" onClick={() => setShowAll(true)}>
          ... {more.join(" · ")} · show all
        </button>
      )}
    </div>
  );
}

/** The diffs a Bash command's edits carry (`toolUseResult.bashEditDiff`), one box per file. */
function bashDiffs(meta: Record<string, unknown> | undefined): FileDiff[] {
  const raw = meta?.bashEditDiff as { files?: unknown } | undefined;
  const files = Array.isArray(raw?.files) ? raw.files : [];
  const out: FileDiff[] = [];
  for (const f of files) {
    if (!f || typeof f !== "object") continue;
    const rec = f as { filePath?: unknown; hunks?: unknown };
    if (typeof rec.filePath !== "string") continue;
    const hunks = hunksFromPatch(rec.hunks);
    let added = 0;
    let removed = 0;
    for (const h of hunks) {
      for (const r of h) {
        if (r.t === "add") added++;
        else if (r.t === "del") removed++;
      }
    }
    if (added + removed > 0 && hunks.some((h) => collapseContext(h).length > 0)) out.push({ path: rec.filePath, hunks, added, removed });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The text box (every other tool)
// ---------------------------------------------------------------------------

/** Lines the box draws before "show all". */
export const OUT_LINE_CAP = 30;
/** B497: an MCP call's arguments, one per line, before "show arguments". */
export const MCP_ARG_LINE_CAP = 12;

/** Claude Code's Read result: "   12→text" (older) or "   12\ttext". */
const READ_LINE = /^\s*(\d+)(?:→|\t)(.*)$/;

/** B402: a multi-line command shows this many lines before "show command". */
export const LEAD_LINE_CAP = 2;
/** B402: next to the files a command changed, its output shows this many lines (the diff is the point). */
export const OUT_LINE_CAP_WITH_DIFF = 3;

function OutBox({ text, numbered = false, lead, leadNoun = "command", leadCap = LEAD_LINE_CAP, cap = OUT_LINE_CAP }: { text: string; numbered?: boolean; lead?: string; leadNoun?: string; leadCap?: number; cap?: number }) {
  const [showAll, setShowAll] = useState(false);
  const [showLead, setShowLead] = useState(false);
  // B402 (owner, two shots against Claude Code): a long command (a heredoc) and its whole output
  // stood before the diff - a wall of text. Claude Code draws the command in two lines ending in
  // "…"; so does this box, and a click shows the rest.
  const leadLines = lead ? lead.split("\n") : [];
  const leadClamped = !showLead && leadLines.length > leadCap;
  const leadShown = leadClamped ? `${leadLines.slice(0, leadCap).join("\n")} …` : lead;
  const lines = useMemo(() => {
    const t = text.endsWith("\n") ? text.slice(0, -1) : text;
    return t === "" ? [] : t.split("\n");
  }, [text]);
  const shown = showAll ? lines : lines.slice(0, cap);
  const hidden = lines.length - shown.length;
  const parsed = numbered ? shown.map((l) => READ_LINE.exec(l)) : [];
  const allNumbered = numbered && parsed.length > 0 && parsed.every(Boolean);
  if (lines.length === 0 && !lead) return <div className="lc-nc-dline">no output</div>;
  return (
    <>
      <div className="lc-nc-box" data-testid="nc-out">
        {lead && (
          <div className="lc-nc-leadwrap">
            <div className="lc-nc-lead" data-testid="nc-lead">
              {leadShown}
            </div>
            {leadClamped && (
              <button type="button" className="lc-nc-more lc-nc-leadmore" data-testid="nc-lead-more" onClick={() => setShowLead(true)}>
                show {leadNoun} ({leadLines.length} lines)
              </button>
            )}
          </div>
        )}
        {allNumbered
          ? parsed.map((m, i) => (
              <div key={i} className="lc-nc-ol">
                <span className="n">{m![1]}</span>
                <span className="x">{m![2]}</span>
              </div>
            ))
          : shown.join("\n")}
      </div>
      {hidden > 0 && (
        <button type="button" className="lc-nc-more" data-testid="nc-out-more" onClick={() => setShowAll(true)}>
          show all ({lines.length} lines)
        </button>
      )}
    </>
  );
}

function todoText(input: Record<string, unknown>): string {
  const todos = Array.isArray(input.todos) ? (input.todos as Array<Record<string, unknown>>) : [];
  return todos
    .map((t) => `${t.status === "completed" ? "[x]" : t.status === "in_progress" ? "[~]" : "[ ]"} ${String(t.content ?? "")}`)
    .join("\n");
}

export function NewToolBody({ block }: { block: ToolBlock }) {
  const images = useMemo(() => resultImages(block.result?.content), [block.result?.content]);
  const kind = actionKind(block);
  const input = block.input ?? {};
  const filePath = typeof input.file_path === "string" ? (input.file_path as string) : null;
  // One array per result, so the lightbox keeps what a thumbnail resolved from disk.
  const strip = useMemo<LightboxImage[]>(
    () =>
      images.length > 0
        ? stripOf(images)
        : filePath
          ? [{ dataUrl: null, path: filePath, caption: filePath }]
          : [],
    [images, filePath],
  );
  const diff = useMemo(
    () => (kind === "edit" || kind === "create" ? fileDiffOf(block.toolName, input, block.result?.meta) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, block.toolName, block.input, block.result?.meta],
  );
  const bash = useMemo(() => (kind === "command" ? bashDiffs(block.result?.meta) : []), [kind, block.result?.meta]);

  if (images.length > 0) {
    return (
      <>
        <ImageStrip images={strip} />
        <div className="lc-nc-dline">
          {imagesSizeLine(images)}
        </div>
      </>
    );
  }
  if (kind === "image" && filePath && block.result && !block.result.isError) {
    return <ImageStrip images={strip} />;
  }
  // The dispatch and the question are controls (open the worker, the chosen answers), not text.
  // A message to a running worker (SendMessage) is the same kind of card: who it went to and what
  // it said - its result alone ("Message queued for delivery.") told the reader nothing.
  if (kind === "agent" || kind === "question" || block.toolName === "SendMessage") {
    return (
      <ToolOutputExpandedContext.Provider value={true}>
        <ToolWidget block={block} />
      </ToolOutputExpandedContext.Provider>
    );
  }
  const result = block.result;
  const text = result ? resultText(block) : "";
  if (result?.isError) return <OutBox text={text} />;
  if (diff) return <NewDiffBox diff={diff} />;
  if (kind === "command") {
    const cmd = typeof input.command === "string" ? input.command : "";
    return (
      <>
        {result ? (
          <OutBox text={text} lead={cmd.includes("\n") ? cmd : undefined} cap={bash.length > 0 ? OUT_LINE_CAP_WITH_DIFF : OUT_LINE_CAP} />
        ) : (
          <div className="lc-nc-dline">running…</div>
        )}
        {bash.map((d) => (
          <NewDiffBox key={d.path} diff={d} />
        ))}
      </>
    );
  }
  // B497: an MCP call opens as Claude Code prints it - its arguments, then its result under them.
  if (isMcpTool(block.toolName) && Object.keys(input).length > 0) {
    const args = mcpArgs(input, "\n");
    if (!result) {
      return (
        <>
          <OutBox text="" lead={args} leadNoun="arguments" leadCap={MCP_ARG_LINE_CAP} />
          <div className="lc-nc-dline">running…</div>
        </>
      );
    }
    return <OutBox text={text} lead={args} leadNoun="arguments" leadCap={MCP_ARG_LINE_CAP} />;
  }
  if (kind === "todo") return <OutBox text={todoText(input)} />;
  if (kind === "skill" && block.skillBody) return <OutBox text={block.skillBody} />;
  if (!result) return <div className="lc-nc-dline">running…</div>;
  return <OutBox text={text} numbered={kind === "read"} />;
}
