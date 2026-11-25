// @vitest-environment jsdom
//
// T1756 / L13 point 2 — the waiting room's STORE: park, list, take out, and survive a restart.
// The acceptance line these pin: "WHEN the launcher restarts THE SYSTEM SHALL restore the
// session's parked items" - which is why the key is the session id, not the tab id.

import { describe, it, expect, beforeEach } from "vitest";
import {
  park,
  parkedPreview,
  readWaitingRoom,
  unpark,
  waitingRoomCount,
  waitingRoomKey,
} from "@/lib/waiting-room";

const SESSION = "sess-alpha";

beforeEach(() => window.localStorage.clear());

describe("waiting room store (T1756)", () => {
  it("parks text and lists it newest first", () => {
    park(SESSION, "first thought", [], 1000);
    park(SESSION, "second thought", [], 2000);
    const room = readWaitingRoom(SESSION);
    expect(room.map((i) => i.text)).toEqual(["second thought", "first thought"]);
    expect(waitingRoomCount(SESSION)).toBe(2);
  });

  it("empty text is not a thought", () => {
    park(SESSION, "   \n  ", [], 1000);
    expect(waitingRoomCount(SESSION)).toBe(0);
  });

  it("survives a restart: a fresh read of the same session id returns the items", () => {
    park(SESSION, "keep me", [], 1000);
    // A restart is exactly this: no in-memory state, the same storage, the same session id.
    const afterRestart = readWaitingRoom(SESSION);
    expect(afterRestart).toHaveLength(1);
    expect(afterRestart[0]!.text).toBe("keep me");
  });

  it("the room belongs to the SESSION, so a resume in another tab still finds it", () => {
    expect(waitingRoomKey(SESSION, "tab-7")).toBe(SESSION);
    park(waitingRoomKey(SESSION, "tab-7"), "parked before the resume", [], 1000);
    // resumed: new tab id, same session uuid
    expect(readWaitingRoom(waitingRoomKey(SESSION, "tab-99"))).toHaveLength(1);
    // and a pane with no session yet falls back to its tab id, so nothing is dropped on the floor
    expect(waitingRoomKey(null, "tab-7")).toBe("tab-7");
    expect(waitingRoomKey("   ", "tab-7")).toBe("tab-7");
  });

  it("unpark removes exactly one item and leaves the rest", () => {
    park(SESSION, "a", [], 1000);
    const room = park(SESSION, "b", [], 2000);
    const left = unpark(SESSION, room[0]!.id);
    expect(left.map((i) => i.text)).toEqual(["a"]);
    expect(readWaitingRoom(SESSION).map((i) => i.text)).toEqual(["a"]);
  });

  it("an emptied room leaves no key behind, and garbage in storage reads as empty", () => {
    const room = park(SESSION, "only", [], 1000);
    unpark(SESSION, room[0]!.id);
    expect(window.localStorage.getItem(`lc-waiting-room:${SESSION}`)).toBeNull();
    window.localStorage.setItem(`lc-waiting-room:${SESSION}`, "{not json");
    expect(readWaitingRoom(SESSION)).toEqual([]);
    window.localStorage.setItem(`lc-waiting-room:${SESSION}`, JSON.stringify([{ nope: 1 }]));
    expect(readWaitingRoom(SESSION)).toEqual([]);
  });

  it("the row preview is one line, cut with an ellipsis", () => {
    expect(parkedPreview("line one\nline two")).toBe("line one");
    expect(parkedPreview("x".repeat(200))).toBe(`${"x".repeat(80)}…`);
  });

  it("two sessions do not see each other's room (no cross-session queue)", () => {
    park(SESSION, "mine", [], 1000);
    expect(waitingRoomCount("sess-beta")).toBe(0);
  });
});
