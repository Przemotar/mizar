// The sessions of the left panel in their groups (sidebar-inbox.ts): pinned, waiting, working, seen; then folded, what is
// old, put away or muted. A row never moves under the pointer: while it is over the list the rows keep their places, and
// only what the user does there, or a session that comes or goes, puts them in order.
import { useRef, useState } from "react";
import { Bell, BellOff, Check, ChevronRight, Mail, SquareArrowOutUpRight, Star, X } from "lucide-react";
import { JoinedRows } from "@/lib/joined-rows";
import { closeFromList, closeRow, type Closable } from "@/lib/list-close";
import { closeTabWithConfirm } from "@/lib/close-guard";
import { openSessionItem } from "@/lib/open-session-item";
import { isMuted, useQuietRulesStore } from "@/lib/quiet-rules";
import type { SessionItem, SessionList as List } from "@/lib/session-list";
import type { InboxGroupName, InboxLayout } from "@/lib/sidebar-inbox";
import { useProjectColorResolver } from "@/lib/use-project-color";
import { useInboxStore, type InboxFold } from "@/stores/inboxStore";
import { usePinStore } from "@/stores/pinStore";
import { useTabsStore } from "@/stores/tabsStore";
import { MenuGroup, MenuItem, PointMenu } from "../ui/Menu";
import type { RowDeeds } from "./RowActions";
import { SessionRow } from "./SessionRow";
import { UndoToasts } from "./UndoToasts";

// the sessions that joined just now, told by the store itself: a list drawn later never takes its rows for new ones
const joined = new JoinedRows();
useTabsStore.subscribe((s, prev) => {
  if (s.tabs !== prev.tabs) joined.note(prev.tabs.map((t) => t.tabId), s.tabs.map((t) => t.tabId), Date.now());
});

type Groups = InboxLayout<SessionItem>;

/** The groups as drawn: the last ones, with fresh rows, while the pointer holds them and the same sessions are there. */
export function holdOrder(fresh: Groups, held: Groups | null): Groups {
  if (!held) return fresh;
  const names = Object.keys(fresh) as InboxGroupName[];
  const now = new Map(names.flatMap((g) => fresh[g].map((i) => [i.key, i] as const)));
  const before = names.flatMap((g) => held[g]);
  if (before.length !== now.size || before.some((i) => !now.has(i.key))) return fresh;
  return Object.fromEntries(names.map((g) => [g, held[g].map((i) => now.get(i.key)!)])) as unknown as Groups;
}

const nameOf = (i: SessionItem) => (i.title ? `${i.name} · ${i.title}` : i.name);

export function SessionList({ list }: { list: List }) {
  const marks = useInboxStore();
  const rules = useQuietRulesStore((s) => s.byProject);
  const colorOf = useProjectColorResolver();
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const [menu, setMenu] = useState<{ key: string; at: { x: number; y: number } } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  const drawn = useRef<Groups | null>(null);
  const [, redraw] = useState(0);

  const groups = holdOrder(list.groups, inside.current ? drawn.current : null);
  drawn.current = groups;
  /** The user did something to a row: it goes where it belongs now, and the keyboard stays in the list. */
  const done = () => {
    drawn.current = null;
    setTimeout(() => {
      const el = box.current;
      if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>(".lc-row-main") ?? el).focus({ preventScroll: true });
    }, 60);
  };

  const settled = (i: SessionItem) => groups.settled.some((r) => r.key === i.key);
  const deedsOf = (i: SessionItem): RowDeeds => {
    const did = (run: () => void) => () => {
      run();
      done();
    };
    const ours = i.detached?.kind !== "outside";
    return {
      settled: settled(i),
      settle: did(() => (settled(i) ? marks.unsettle : marks.settle)(i.key, nameOf(i))),
      mute: did(() => {
        const was = rules[i.project] ?? { mode: "all" as const };
        const set = useQuietRulesStore.getState().setRule;
        set(i.project, { mode: isMuted(was) ? "all" : "muted" });
        marks.offerUndo(isMuted(was) ? "Unmuted" : "Muted", i.name, () => set(i.project, was));
      }),
      pin: i.uuid ? did(() => usePinStore.getState().toggle(i.uuid!, { cwd: i.folder, title: i.title })) : undefined,
      close: ours ? did(() => {
        if (!i.uuid) closeTabWithConfirm(i.key);
        else if (i.detached?.ended) usePinStore.getState().toggle(i.uuid); // only its pin is left
        else closeRow({ uuid: i.uuid, name: nameOf(i), tab: i.tab }, i.tab && !i.tab.asleep ? null : i.attention.kind === "working" ? "working" : null);
      }) : undefined,
    };
  };

  const row = (i: SessionItem, quiet = false) => (
    <SessionRow
      key={i.key}
      item={i}
      color={i.agentId ? colorOf(i.agentId) : undefined}
      active={i.key === activeTabId && i.onScreen}
      lit={!quiet && (i.attention.kind === "needs-you" || i.attention.kind === "error" || i.attention.kind === "limit") && !(i.muted && i.attention.why !== "decision")}
      quiet={quiet}
      isNew={joined.isNew(i.key, Date.now())}
      deeds={deedsOf(i)}
      onMenu={(it, at) => setMenu({ key: it.key, at })}
    />
  );
  const group = (testId: string, label: string, rows: SessionItem[]) =>
    rows.length > 0 && (
      <section aria-label={label} data-testid={testId}>
        <h2 className="lc-group">{label}<span className="n">{rows.length}</span></h2>
        {rows.map((i) => row(i))}
      </section>
    );
  const fold = (f: InboxFold, label: string, rows: SessionItem[], foot?: React.ReactNode) =>
    rows.length > 0 && (
      <section aria-label={label} className="lc-fold">
        <button type="button" className="lc-group is-fold" data-testid={`inbox-fold-${f}`} aria-expanded={marks.open[f]} onClick={() => marks.toggleFold(f)}>
          {label}<ChevronRight size={12} aria-hidden className="chev" /><span className="n">{rows.length}</span>
        </button>
        {marks.open[f] && rows.map((i) => row(i, true))}
        {marks.open[f] && foot}
      </section>
    );

  // another program's session is not the list's to close
  const closable = groups.old.flatMap((i): Closable[] => (i.uuid && !i.detached?.ended && i.detached?.kind !== "outside" ? [{ uuid: i.uuid, name: nameOf(i), tab: i.tab }] : []));
  const on = menu && list.items.find((i) => i.key === menu.key);
  const deeds = on ? deedsOf(on) : null;
  return (
    <div
      className="lc-list"
      data-testid="session-inbox"
      ref={box}
      tabIndex={-1}
      onPointerEnter={() => void (inside.current = true)}
      onPointerLeave={() => {
        inside.current = false;
        redraw((n) => n + 1);
      }}
    >
      {group("inbox-pinned", "Pinned", groups.pinned)}
      {groups.back.length > 0 && <section aria-label="Waiting for you" data-testid="inbox-back">{groups.back.map((i) => row(i))}</section>}
      {group("inbox-working", "Working", groups.working)}
      {group("inbox-seen", "Seen", groups.seen)}
      {fold("old", "Older than a day", groups.old, closable.length > 1 && (
        <button type="button" className="lc-list-all" data-testid="inbox-close-old" onClick={() => closeFromList(closable)}>Close all older</button>
      ))}
      {fold("settled", "Settled", groups.settled)}
      {fold("muted", "Muted", groups.muted)}
      {menu && on && deeds && (
        <PointMenu at={menu.at} testId="sidebar-session-menu" onClose={() => {
          setMenu(null);
          done();
        }}>
          <MenuGroup>
            <MenuItem icon={<SquareArrowOutUpRight size={14} />} testId="inbox-menu-open" onSelect={() => void openSessionItem(on)}>{on.onScreen ? "Go to its pane" : "Open in a pane"}</MenuItem>
          </MenuGroup>
          <MenuGroup>
            {deeds.pin && <MenuItem icon={<Star size={14} />} testId="inbox-menu-pin" onSelect={deeds.pin}>{on.pinned ? "Unpin" : "Pin to the top"}</MenuItem>}
            <MenuItem icon={<Check size={14} />} shortcut="E" testId="inbox-menu-settle" onSelect={deeds.settle}>{deeds.settled ? "Unsettle" : "Settle"}</MenuItem>
            {on.tab && on.attention.kind === "quiet" && on.attention.ageMs !== null && (
              <MenuItem icon={<Mail size={14} />} testId="sidebar-mark-unread" onSelect={() => marks.markRowUnread(on.key, nameOf(on))}>Mark as unread</MenuItem>
            )}
            <MenuItem icon={on.muted ? <Bell size={14} /> : <BellOff size={14} />} testId="inbox-menu-mute" onSelect={deeds.mute}>{on.muted ? "Unmute project" : "Mute project"}</MenuItem>
          </MenuGroup>
          {deeds.close && (
            <MenuGroup>
              <MenuItem icon={<X size={14} />} testId="inbox-menu-close" onSelect={deeds.close}>Close</MenuItem>
            </MenuGroup>
          )}
        </PointMenu>
      )}
      <UndoToasts onDone={done} />
    </div>
  );
}
