// B433 (the maintainer's pick 2026-11-02, Remote Control from variant 3): Remote Control is per session in
// Claude Code, and a running session can join (`/remote-control`), so the switch sits on the
// session (the pane's ⋯ menu) with a "remote" mark in its header; the default for new sessions
// is a Settings switch. The default lives on the Rust side (a file in the app's config folder,
// `agents::remote_control_default_set`), so every spawn - in-app or from outside - follows it; the
// `remote_control` key of agents-config.yaml stays the fallback until he moves the switch once.

import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { writeSession } from "@/lib/tauri";
import { derivePaneState, usePaneActivityStore, type PaneStateKind } from "@/stores/paneActivityStore";
import { isDriving } from "@/lib/subagent-direct";

/** The switch's position: the maintainer's choice, or (never moved) the config key's value. */
export async function readRemoteControlDefault(): Promise<boolean> {
  try {
    return (await invoke<boolean>("remote_control_default")) === true;
  } catch {
    return false;
  }
}

/** Move the default for new sessions; returns what the next spawn will do. */
export async function saveRemoteControlDefault(on: boolean): Promise<boolean> {
  return (await invoke<boolean>("remote_control_default_set", { on })) === true;
}

/** The command a running session joins Remote Control with (Claude Code 2.1.316: `/remote-control`, alias `/rc`). */
export const REMOTE_CONTROL_COMMAND = "/remote-control";

/** A session's identity across a resume (which reuses the uuid): the uuid and when it started. */
export function sessionKey(session: { session_id: string; spawned_at: string }): string {
  return `${session.session_id}@${session.spawned_at}`;
}

interface RemoteControlState {
  /** Sessions that joined from the ⋯ menu after they started (by `sessionKey`). */
  joined: Record<string, true>;
  join: (key: string) => void;
  /** B545: the link Claude Code gave for a session in Remote Control (by session id). */
  links: Record<string, string>;
  setLink: (sessionId: string, url: string | null) => void;
}

export const useRemoteControlStore = create<RemoteControlState>((set) => ({
  joined: {},
  join: (key) => set((s) => (s.joined[key] ? s : { joined: { ...s.joined, [key]: true } })),
  links: {},
  setLink: (sessionId, url) =>
    set((s) => {
      if ((s.links[sessionId] ?? null) === url) return s;
      const links = { ...s.links };
      if (url) links[sessionId] = url;
      else delete links[sessionId];
      return { links };
    }),
}));

/** B545 (the maintainer's pick C, 2026-11-19): the link in Claude Code's "/remote-control is active · Continue
 *  here, on your phone, or at <url>" line; null for any other Remote Control line. */
export function remoteControlLink(text: string): string | null {
  const m = /remote-control is active\b[^\n]*?(https:\/\/\S+)/i.exec(text);
  return m ? m[1].replace(/[).,;]+$/, "") : null;
}

/** Is this session in Remote Control: started with it (or the backend knows it joined), joined here,
 *  or Claude Code said so with its link (B545: a session Claude Code's own setting put there). */
export function isRemoteOn(
  session: { session_id: string; spawned_at: string; remote_control?: boolean } | null | undefined,
  joined: Record<string, true>,
  links: Record<string, string> = {},
): boolean {
  if (!session) return false;
  return session.remote_control === true || joined[sessionKey(session)] === true || !!links[session.session_id];
}

export interface RemoteControlGuardInput {
  status: "spawning" | "ready" | "ended" | "error";
  /** A menu is on the screen (`menuOpenByTab`): a CR would answer it. */
  menuOpen: boolean;
  paneState: PaneStateKind;
  /** A card / subagent drive has the session's keyboard. */
  driving: boolean;
}

/**
 * B433 review (HIGH): why the ⋯ entry may not send `/remote-control` now, or null. The command goes
 * to the terminal with a CR: with a question or a permission on screen that CR would answer it
 * blindly (the send path refuses the same, send-message.ts); while a turn runs or the session is
 * still starting the line would land in Claude Code's queue or its boot screen instead.
 */
export function remoteControlBlock(s: RemoteControlGuardInput): string | null {
  if (s.status !== "ready" || s.paneState === "spawning") return "Available once the session has started";
  if (s.menuOpen) return "Answer the open question or permission first";
  if (s.paneState === "busy" || s.driving) return "Available when the turn has ended";
  return null;
}

/** The guard's inputs for a tab, as they stand now. */
export function remoteControlGuardNow(tab: { tabId: string; status: RemoteControlGuardInput["status"]; session?: { session_id: string } | null }): RemoteControlGuardInput {
  const a = usePaneActivityStore.getState();
  return {
    status: tab.status,
    menuOpen: Boolean(a.menuOpenByTab[tab.tabId]),
    paneState: derivePaneState(tab.status, a.byTab[tab.tabId], Date.now()),
    driving: tab.session ? isDriving(tab.session.session_id) : false,
  };
}

/** Send `/remote-control` to the session, re-checking the guard at the moment of the write; the
 *  mark is recorded only after the write went through (here, and on the live session in Rust so
 *  an adopting window sees it). Returns null on success, or why it did not go. */
export async function joinRemoteControl(tab: {
  tabId: string;
  status: RemoteControlGuardInput["status"];
  session?: { session_id: string; spawned_at: string } | null;
}): Promise<string | null> {
  const session = tab.session;
  if (!session) return "No session";
  const blocked = remoteControlBlock(remoteControlGuardNow(tab));
  if (blocked) return blocked;
  try {
    await writeSession(session.session_id, `${REMOTE_CONTROL_COMMAND}\r`);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  useRemoteControlStore.getState().join(sessionKey(session));
  void invoke("mark_session_remote_control", { sessionId: session.session_id }).catch(() => {
    /* the mark in this window stands; another window learns it at its next adoption */
  });
  return null;
}
