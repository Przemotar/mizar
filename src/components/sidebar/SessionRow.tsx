// One session in the left panel: whose it is, what waits and for how long, what it is about. The sign is filled for a
// session on the screen and an outline for one that is not. At rest it takes one line.
import { useState } from "react";
import clsx from "clsx";
import { inkOn } from "@/lib/agent-initials";
import { openSessionItem } from "@/lib/open-session-item";
import type { SessionItem } from "@/lib/session-list";
import { TakeOverActions } from "@/components/session/TakeOverActions";
import { RowActions, type RowDeeds } from "./RowActions";

/** What the row's own marks are called in the tests and the gate: a pane's row, one in the background, another program's. */
const ids = (i: SessionItem) =>
  i.tab
    ? { row: "inbox-row", open: "sidebar-session-row", state: "sidebar-session-state" }
    : i.detached!.kind === "background"
      ? { row: "background-session-row", open: "background-session-open", state: "background-session-state" }
      : { row: "outside-session-row", open: "outside-session-open", state: "background-session-state" };

export function SessionRow({ item, color, active, lit, quiet, isNew, deeds, onMenu }: {
  item: SessionItem;
  color?: string;
  /** The pane the user is in. */
  active: boolean;
  /** It waits, and has the light for it. */
  lit: boolean;
  /** Put away or muted: dimmed, never lit. */
  quiet: boolean;
  isNew: boolean;
  deeds: RowDeeds;
  onMenu: (item: SessionItem, at: { x: number; y: number }) => void;
}) {
  const [opening, setOpening] = useState(false);
  const { attention: a, detached } = item;
  const failed = a.kind === "error" || a.kind === "limit";
  const oneLine = a.kind === "quiet" || a.kind === "ended";
  const id = ids(item);
  const open = async () => {
    if (opening) return;
    setOpening(true);
    await openSessionItem(item).finally(() => setOpening(false));
  };
  return (
    <div
      className={clsx("lc-row", oneLine && "is-one", lit && "is-lit", failed && "is-trouble", quiet && "is-quiet", active && "is-active", isNew && "lc-enter-rise")}
      data-testid={id.row}
      data-row={item.key}
      data-session={item.uuid}
      data-attention={a.kind}
      data-why={a.why}
    >
      <button
        type="button"
        className="lc-row-main"
        data-testid={id.open}
        data-attention={a.kind}
        data-minimized={item.onScreen ? "0" : "1"}
        aria-current={active || undefined}
        disabled={opening}
        title={item.hint}
        onClick={() => void open()}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(item, { x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(item, { x: r.left + 24, y: r.bottom });
          } else if (e.key.toLowerCase() === "e" && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            deeds.settle();
          }
        }}
      >
        <span className="lc-row-sign" data-off={item.onScreen ? undefined : ""} aria-hidden style={color ? { ["--p" as string]: color, color: item.onScreen ? inkOn(color) : undefined } : undefined}>
          {item.sign}
        </span>
        <span className="name">{item.name}</span>
        {oneLine && item.title && <span className="title">{item.title}</span>}
        {item.word && <span className="word" data-testid={id.state}>{item.word}</span>}
        {item.time && <span className="time">{item.time}</span>}
        {!oneLine && <span className="title">{item.title ?? (a.kind === "starting" ? "" : "New session")}</span>}
      </button>
      <span className="lc-row-acts">
        {detached?.kind === "outside" && detached.machine && <TakeOverActions session={detached.machine} hasProject={!!item.agentId} />}
        <RowActions item={item} deeds={deeds} />
      </span>
    </div>
  );
}
