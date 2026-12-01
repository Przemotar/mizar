// T1781 (owner s847 09:09) — "when I have a file copied and I paste in the input box, it should
// paste that file as an attachment".
//
// WHAT HAPPENS TODAY: the composer handles a clipboard BITMAP (saved as a PNG, chipped) and plain
// text (pasted as words, s841/T1772), and it handles a DRAG-DROP of files (chips, paths sent to
// the session). A FILE on the clipboard — Explorer's Ctrl+C, which puts CF_HDROP on the board —
// is none of those: the paste event carries `Files` in `clipboardData`, each with a name and a
// size, and on Windows nothing in the launcher looked at them.
//
// THE RULE (his decision, recorded on the task): reuse the DROP path, never invent a third
// attachment mechanism. A file reaches the session as a path attachment whatever the gesture.
//
// This module is the pure half: what a paste's `clipboardData` MEANS. The browser's clipboard API
// gives a real `File` with a name but no path, so the routing verdict below names what each item
// needs — an image becomes a PNG the way a pasted bitmap does; a file with a resolvable path goes
// to the drop path; and a file whose path the webview will not reveal is reported, never silently
// dropped (the owner's rule: nothing the operator believes he attached may vanish).

/** The line the composer shows when a pasted file carries no path the launcher can send. */
export function noPathNotice(names: string[]): string {
  const list = names.join(", ");
  return (
    `Pasted ${names.length === 1 ? "file" : "files"} (${list}) could not be attached: this paste ` +
    `carried no file path. Drag the ${names.length === 1 ? "file" : "files"} into the pane instead — ` +
    `a drop always carries the path.`
  );
}
