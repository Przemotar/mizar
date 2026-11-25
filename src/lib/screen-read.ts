// B411 stage 2b: every read PtyLiveStatus makes of a terminal buffer, in one place, over the
// `ScreenSource` interface (an xterm `Terminal`, or the Rust model's frames via `screen-buffer.ts`),
// so the differential test (`__tests__/screen-read.b411.test.ts`) and the bench run the very reads
// the poller runs, on both sources.

import { rowIsDimText, type RowCell } from "@/lib/pty-activity";
import { styledRowText, type StyledCell } from "@/lib/pty-reply";
import type { ScreenBuffer, ScreenCell, ScreenLine, ScreenSource } from "@/lib/screen-buffer";

/** The visible screen, top to bottom: each row's `translateToString(true)` and its line. */
export function readViewport(src: ScreenSource): { lines: string[]; bufLines: (ScreenLine | undefined)[] } {
  const buf = src.buffer.active;
  const lines: string[] = [];
  const bufLines: (ScreenLine | undefined)[] = [];
  const start = buf.baseY;
  for (let r = start; r < start + src.rows; r++) {
    const line = buf.getLine(r);
    bufLines.push(line);
    lines.push(line?.translateToString(true) ?? "");
  }
  return { lines, bufLines };
}

/** The `n` scrollback rows directly above the viewport, oldest first (T1832). */
export function rowsAbove(buf: Pick<ScreenBuffer, "baseY" | "getLine">, n: number): string[] {
  const out: string[] = [];
  for (let r = Math.max(0, buf.baseY - n); r < buf.baseY; r++) out.push(buf.getLine(r)?.translateToString(true) ?? "");
  return out;
}

/** The scrollback rows above the viewport with their lines (B390: a reply taller than the pane). */
export function readAbove(buf: Pick<ScreenBuffer, "baseY" | "getLine">, n: number, lines: string[], bufLines: (ScreenLine | undefined)[]): void {
  for (let r = Math.max(0, buf.baseY - n); r < buf.baseY; r++) {
    const line = buf.getLine(r);
    bufLines.push(line);
    lines.push(line?.translateToString(true) ?? "");
  }
}

/** A row with its bold / italic cells marked (B43), the reply reader's view of it. */
export function styledRow(line: ScreenLine, cellBuf: ScreenCell): string {
  const cells: StyledCell[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x, cellBuf);
    if (!cell || cell.getWidth() === 0) continue;
    cells.push({ chars: cell.getChars(), bold: cell.isBold() !== 0, italic: cell.isItalic() !== 0 });
  }
  return styledRowText(cells);
}

/** B13: the on-demand read a driver uses - the visible rows and each row's dim verdict. */
export function readScreenRows(src: ScreenSource, cellBuf: ScreenCell): { lines: string[]; dimRows: boolean[] } {
  const buf = src.buffer.active;
  const lines: string[] = [];
  const dimRows: boolean[] = [];
  for (let r = buf.baseY; r < buf.baseY + src.rows; r++) {
    const line = buf.getLine(r);
    lines.push(line?.translateToString(true) ?? "");
    const cells: RowCell[] = [];
    if (line) {
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x, cellBuf);
        const chars = cell?.getChars() ?? "";
        if (!chars || !chars.trim()) continue;
        cells.push({ chars, dim: Boolean(cell?.isDim()) });
      }
    }
    dimRows.push(rowIsDimText(cells));
  }
  return { lines, dimRows };
}
