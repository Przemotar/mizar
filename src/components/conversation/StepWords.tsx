import type { RowTitle } from "@/lib/conversation-new";

/** A step's words: the verb, then what it acts on; a command is data, so it is monospace. */
export function StepWords({ title, command }: { title: RowTitle; command: boolean }) {
  return (
    <>
      {title.verb} {title.name && <b className={command ? "lc-nc-cmd" : undefined}>{title.name}</b>}
      {title.suffix && <span className="lc-nc-suffix"> {title.suffix}</span>}
    </>
  );
}
