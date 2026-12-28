// What a permission card shows of the call it asks about: the command, Claude Code's own reasons, the file it would write.
import { useState } from "react";
import { excerptAbove, isFileExcerpt, type AuqMenu } from "@/lib/pty-auq";
import { PENDING_FILE_PREVIEW_ROWS, type PendingWriteFile } from "../../conversation/pending-approval";
import { AutoDenyDrain, autoDenySeconds } from "../AutoDenyDrain";

export type AskedFile = PendingWriteFile | NonNullable<NonNullable<AuqMenu["permission"]>["file"]>;

/** The same request asked again is another request: who asks and which of how many tell them apart. */
export const requestKeyOf = (menu: AuqMenu): string => JSON.stringify([menu.header, menu.permission?.command, menu.permission?.description]);

export function PermissionFacts({ menu, file }: { menu: AuqMenu; file: AskedFile | null }) {
  const p = menu.permission;
  if (!p) return null;
  return (
    <>
      {p.command && p.command.trim() !== file?.name && <pre className="lc-ask-code" data-testid="pty-auq-command">{p.command}</pre>}
      {p.description && <div className="lc-ask-note">{p.description}</div>}
      {p.reason && <div className="lc-ask-reason" role="note" data-testid="pty-auq-reason">{p.reason}</div>}
      {p.about && <div className="lc-ask-note" data-testid="pty-auq-about">{p.about}</div>}
      {/* the countdown ticks in the head; its sentence stays only where it names no time the clock could run on */}
      {p.autoDeny && autoDenySeconds(p.autoDeny) === null && <div className="lc-ask-note" role="note" data-testid="pty-auq-autodeny">{p.autoDeny}</div>}
      {p.autoDeny && <AutoDenyDrain text={p.autoDeny} requestKey={requestKeyOf(menu)} />}
    </>
  );
}

/** The whole file a Write would create, folded to its first rows; never the screen's tail of it. */
export function WholeFile({ file }: { file: AskedFile }) {
  const [open, setOpen] = useState(false);
  const rows = file.text.split("\n");
  const folds = rows.length > PENDING_FILE_PREVIEW_ROWS + 3;
  return (
    <div className="lc-ask-file" data-testid="pty-auq-pending-file">
      <div className="lc-ask-file-title" data-testid="pty-auq-file-title">
        <span>{file.title}</span>
        <span className="n">{`${file.lineCount} ${file.lineCount === 1 ? "line" : "lines"}`}</span>
      </div>
      <pre className="lc-ask-code" data-testid="pty-auq-file" data-folded={folds && !open ? "1" : "0"}>
        {folds && !open ? rows.slice(0, PENDING_FILE_PREVIEW_ROWS).join("\n") : file.text}
      </pre>
      {folds && (
        <button type="button" className="lc-ask-more" data-testid="pty-auq-file-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Show the first lines only" : `+${rows.length - PENDING_FILE_PREVIEW_ROWS} more lines`}
        </button>
      )}
    </div>
  );
}

const CHANGE_ROW = /^\s*\d+ ([-+])/;
/** An edit's excerpt with one unchanged row on each side of a change, not three. */
function nearChanges(rows: string[]): string[] {
  if (!rows.some((r) => CHANGE_ROW.test(r))) return rows;
  return rows.filter((_, i) => rows.slice(Math.max(0, i - 1), i + 2).some((r) => CHANGE_ROW.test(r)));
}

/** What Claude Code drew above the question: rows of a file (an edit's changes marked), or words. */
export function Preamble({ menu, tight, wide }: { menu: AuqMenu; tight: boolean; wide: boolean }) {
  const text = menu.preamble;
  if (!text) return null;
  if (!isFileExcerpt(text)) return <div className="lc-ask-note" data-wide={wide ? "1" : undefined}>{text}</div>;
  const above = excerptAbove(text);
  const rows = tight ? nearChanges(text.split("\n")) : text.split("\n");
  return (
    <>
      {/* the excerpt starts where Claude Code's screen did; the rows above it are named */}
      {above && <div className="lc-ask-note" data-testid="pty-auq-file-above">{above.trim()}</div>}
      <pre className="lc-ask-code" data-testid="pty-auq-file">
        {menu.permission && /\bedit\b/i.test(menu.permission.tool ?? "")
          ? rows.map((row, k) => {
              const mark = CHANGE_ROW.exec(row)?.[1];
              return <span key={k} className="lc-ask-file-row" data-diff={mark === "-" ? "del" : mark === "+" ? "add" : undefined}>{row || " "}</span>;
            })
          : text}
      </pre>
    </>
  );
}
