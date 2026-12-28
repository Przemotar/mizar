// The left panel's sessions, one row each, whatever holds them (B911): a pane of this window, Claude Code's background,
// another program. Everything is read off the stores by one function, so the list, its count and Ctrl/Cmd+J agree; the
// groups and their order are sidebar-inbox.ts.
import { agentInitials, tabInitials } from "@/lib/agent-initials";
import { attentionState, IDLE, type AttentionState } from "@/lib/attention-state";
import { agentForCwd, agentForSessionCwd, folderName, muteKeyOf, paneSessionIds } from "@/lib/background-sessions";
import { detachedRows, type DetachedRow } from "@/lib/detached-rows";
import { sessionOf } from "@/lib/list-close";
import { isMuted, useQuietRulesStore } from "@/lib/quiet-rules";
import { compactAge } from "@/lib/relative-time";
import { cacheTitle, sessionCache } from "@/lib/session-cache";
import { useSharedNow } from "@/lib/shared-clock";
import { arrangeInbox, detachedAttention, type InboxItem, type InboxLayout } from "@/lib/sidebar-inbox";
import { useTakeover } from "@/lib/take-over";
import { isRun, workOwner } from "@/lib/work-owner";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { useInboxStore } from "@/stores/inboxStore";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { useLoginStore } from "@/stores/loginStore";
import { asksDecision, usePaneActivityStore } from "@/stores/paneActivityStore";
import { lastReplyAt, seenAt, usePaneSignalStore, useSeenVersionStore } from "@/stores/paneSignalStore";
import { usePinStore } from "@/stores/pinStore";
import { useStatuslineFeedStore } from "@/stores/statuslineFeedStore";
import { isSessionTab, useTabsStore, type Tab } from "@/stores/tabsStore";

/** One session of the list. */
export interface SessionItem extends InboxItem {
  attention: AttentionState;
  pinned: boolean;
  muted: boolean;
  onScreen: boolean;
  /** Its conversation; none while a new session starts. */
  uuid?: string;
  /** The pane that holds it, or the session no pane holds. */
  tab?: Tab;
  detached?: DetachedRow;
  /** Its project's name, sign and id (a colour is known by the id; none = grey). */
  name: string;
  sign: string;
  agentId?: string;
  /** What it is about, when it has a title of its own. */
  title: string | null;
  /** The project's key in the quiet rules: a session in a folder of no project has the folder. */
  project: string;
  folder: string | null;
  /** The state's word where the row has to say one ("question", "subagent"), and how long it holds. */
  word: string;
  time: string;
  hint: string;
}

/** How long, in the list: it does not tick by the second. */
const listAge = (ms: number | null): string => (ms === null ? "" : ms < 60_000 ? "now" : compactAge(ms));

/** The words a row does not say: a session at rest, and plain work (its group and its place say it). */
const wordOf = (a: AttentionState): string => (a.word === IDLE || (a.kind === "working" && a.word === "working") ? "" : a.word);

function paneItems(now: number): SessionItem[] {
  const { byTab, menuOpenByTab, reportOnlyByTab } = usePaneActivityStore.getState();
  const cc = useCcStatusStore.getState().bySession;
  const signedOut = useLoginStore.getState().signedOutByTab;
  const asks = useActivityLineStore.getState().byTab;
  const ttl = usePaneSignalStore.getState().cacheTtlByTab;
  const readings = useStatuslineFeedStore.getState().bySession;
  const lastRequests = useLastRequestStore.getState().byKey;
  const pins = usePinStore.getState().pins;
  const rules = useQuietRulesStore.getState().byProject;
  const hosted = useDetachedSessionsStore.getState().hosted;
  return useTabsStore.getState().tabs.filter(isSessionTab).map((tab) => {
    const id = tab.tabId;
    const uuid = sessionOf(tab);
    // a sleeping pane holds no process, but its session can run in the background: the row says what that one does
    const live = tab.asleep ? hosted.find((h) => h.session_uuid === uuid && !h.exited) : undefined;
    const attention = live
      ? detachedAttention(live.cc_state ?? null, live.last_activity_ms, seenAt(live.session_uuid), now)
      : attentionState({
          status: tab.status, activity: byTab[id], menuOpen: asksDecision({ menuOpenByTab, reportOnlyByTab }, id), asksPermission: asks[id]?.ask?.kind === "allow",
          atLimit: Boolean(uuid && cc[uuid]?.usageLimit), signedOut: Boolean(signedOut[id]), seenAt: seenAt(id), lastReplyAt: lastReplyAt(id), now, ttlMs: ttl[id],
        });
    const cache = sessionCache({ reading: uuid ? readings[uuid] : null, lastEndTurnTs: lastRequestAt(lastRequests, id, uuid), ttlMs: ttl[id], now });
    // the last request, not the moment an old conversation was opened again
    const idleMs = cache?.lastMs != null ? now - cache.lastMs : attention.ageMs;
    const title = tab.sessionTitle && tab.sessionTitle !== tab.label ? tab.sessionTitle : null;
    return {
      key: id, uuid, tab, attention, idleMs, title, seenAt: seenAt(id), pinned: pins.has(uuid ?? ""), muted: isMuted(rules[tab.agentId]), onScreen: !tab.minimized,
      name: tab.label, sign: tabInitials(tab), agentId: tab.agentId, project: tab.agentId,
      folder: tab.session?.working_dir ?? tab.overrides?.working_dir_override ?? null,
      word: wordOf(attention), time: listAge(attention.kind === "quiet" ? idleMs : attention.ageMs),
      hint: [`${tab.label} · ${title ?? "no title yet"}`, attention.title, cache && cacheTitle(cache, now), tab.minimized && "Not on the screen: a click brings it back"].filter(Boolean).join("\n"),
    };
  });
}

/** Who a session with no pane belongs to. A test's copy is named by what runs it, not by the folder it ends with. */
function ownerOf(row: DetachedRow) {
  const agents = useAgentsStore.getState().agents;
  const agent = row.kind === "background" ? agentForCwd(agents, row.cwd) : agentForSessionCwd(agents, row.cwd);
  const owner = row.kind === "outside" ? workOwner(agents, { cwd: row.cwd, spawnedByCwd: row.machine?.spawned_by_cwd, run: !!row.machine && isRun(row.machine) }) : null;
  const test = owner?.kind === "test";
  return { name: (test ? owner.name : null) ?? agent?.label ?? owner?.name ?? folderName(row.cwd), agentId: test ? undefined : agent?.id };
}

const WHERE = { background: "Runs in the background", outside: "Runs in another program" } as const;

function detachedItem(row: DetachedRow, now: number): SessionItem {
  const { armed, failed } = useTakeover.getState();
  const { name, agentId } = ownerOf(row);
  const attention = detachedAttention(row.state, row.lastActivityMs, seenAt(row.uuid), now);
  const lastMs = row.lastActivityMs ?? useDetachedSessionsStore.getState().lastRequest[row.uuid] ?? null;
  const idleMs = lastMs === null ? null : now - lastMs;
  const project = muteKeyOf(useAgentsStore.getState().agents, row.cwd);
  // opening one from a folder of no project adds the folder (openSessionInPane)
  const opens = row.kind === "outside" ? "watches it here" : agentId || !row.cwd ? "opens it here" : `opens it here and adds ${folderName(row.cwd)} to your projects`;
  const lost = failed?.uuid === row.uuid ? failed.why : null;
  const word = armed?.session_uuid === row.uuid ? "after this turn" : lost ? "could not take over" : row.ended ? "ended" : wordOf(attention);
  const time = row.ended && idleMs === null ? "" : listAge(row.state === "working" || idleMs === null ? now - row.startedAt : idleMs);
  return {
    key: row.uuid, uuid: row.uuid, detached: row, attention, idleMs, name, agentId, project, word, time, title: row.title && row.title !== name ? row.title : null, sign: agentInitials(name),
    seenAt: seenAt(row.uuid), pinned: usePinStore.getState().pins.has(row.uuid), muted: isMuted(useQuietRulesStore.getState().byProject[project]), onScreen: false, folder: row.cwd,
    hint: [`${name}${row.title ? ` · ${row.title}` : ""}`, attention.title, lost && `Could not take it over: ${lost}`, row.ended ? "Ended: a click opens it again" : `${WHERE[row.kind]}: a click ${opens}`, row.cwd].filter(Boolean).join("\n"),
  };
}

export interface SessionList {
  items: SessionItem[];
  groups: InboxLayout<SessionItem>;
}

/** The list as the stores have it now. */
export function sessionListNow(now = Date.now()): SessionList {
  const { hosted, machine, read } = useDetachedSessionsStore.getState();
  const tabs = useTabsStore.getState().tabs;
  const { pins, info } = usePinStore.getState();
  const inbox = useInboxStore.getState();
  // until the first answer a session of ours would read as somebody else's
  const without = read ? detachedRows(hosted, machine, new Set(paneSessionIds(tabs))) : [];
  const known = new Set([...paneSessionIds(tabs), ...without.map((d) => d.uuid)]);
  // a pinned session that has ended keeps its row
  const ended = read ? [...pins].filter((u) => info[u] && !known.has(u)).map((u): DetachedRow => ({ key: u, uuid: u, kind: "background", cwd: info[u]!.cwd, title: info[u]!.title, state: null, lastActivityMs: null, startedAt: now, ended: true })) : [];
  const items = [...paneItems(now), ...[...without, ...ended].filter((d) => !inbox.closing[d.uuid]).map((d) => detachedItem(d, now))];
  return { items, groups: arrangeInbox(items, inbox, now) };
}

/** The same, live: read again when a store it stands on changes, and with the clock the pane headers read. */
export function useSessionList(): SessionList {
  useTabsStore((s) => s.tabs);
  usePaneActivityStore((s) => s.byTab);
  usePaneActivityStore((s) => s.menuOpenByTab);
  usePaneActivityStore((s) => s.reportOnlyByTab);
  useCcStatusStore((s) => s.bySession);
  useLoginStore((s) => s.signedOutByTab);
  useActivityLineStore((s) => s.byTab);
  usePaneSignalStore((s) => s.cacheTtlByTab);
  useStatuslineFeedStore((s) => s.bySession);
  useLastRequestStore((s) => s.byKey);
  useSeenVersionStore((s) => s.v);
  usePinStore((s) => s.pins);
  useQuietRulesStore((s) => s.byProject);
  useAgentsStore((s) => s.agents);
  useDetachedSessionsStore();
  useInboxStore();
  useTakeover();
  return sessionListNow(useSharedNow());
}

/** The sessions that wait for the user, in the list's order. */
export const waitingItems = ({ groups }: SessionList): SessionItem[] => [
  ...groups.pinned.filter((i) => i.attention.kind === "needs-you" && (!i.muted || i.attention.why === "decision")),
  ...groups.back,
];
