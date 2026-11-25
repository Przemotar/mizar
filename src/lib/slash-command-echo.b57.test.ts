// B57 (owner report 2026-10-05 13:16): he typed `/setup`, Claude Code ran `/<plugin>:setup` and
// recorded `<command-name>/<plugin>:setup</command-name>`; the bubble kept saying `/setup`. The
// invocation row now finds the bubble it belongs to, so the bubble can say what ran.

import { describe, expect, it } from "vitest";
import { appendLocalUserEcho, findSlashCommandEcho } from "./message-reducers";
import { parseLocalCommandRow } from "./slash-token";

const send = (prev: Parameters<typeof appendLocalUserEcho>[0], id: string, text: string) =>
  appendLocalUserEcho(prev, { id: `user-local-${id}`, text, timestamp: Date.now() });

const ROW = "<command-message>plugin:setup</command-message>\n<command-name>/plugin:setup</command-name>";

describe("a typed slash command and its invocation row", () => {
  it("the row is an invocation of the full name", () => {
    expect(parseLocalCommandRow(ROW)).toEqual({ kind: "invocation", name: "/plugin:setup", args: "" });
  });

  it("the short name the operator typed is that row's bubble", () => {
    const msgs = send([], "a", "/setup");
    expect(findSlashCommandEcho(msgs, "/plugin:setup", "")).toBe(0);
  });

  it("the full name typed is matched too, arguments included", () => {
    const msgs = send([], "a", "/plugin:setup  fresh   start");
    expect(findSlashCommandEcho(msgs, "/plugin:setup", "fresh start")).toBe(0);
  });

  it("another command, other arguments or prose are not its bubble", () => {
    let msgs = send([], "a", "/settings");
    msgs = send(msgs, "b", "/setup now");
    msgs = send(msgs, "c", "please run setup");
    expect(findSlashCommandEcho(msgs, "/plugin:setup", "")).toBe(-1);
  });

  it("a bubble that already took its row is not taken twice", () => {
    const msgs = send([], "a", "/setup").map((m) => ({ ...m, echoClaimed: true }));
    expect(findSlashCommandEcho(msgs, "/plugin:setup", "")).toBe(-1);
  });
});
