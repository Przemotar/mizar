// B799 (cc-update 2.1.334: "a plugin's SessionStart now fires in terminal and background sessions even
// when the plugin loaded late, possibly twice"): Mizar's mod emptied its buffered lines on every
// session.start, so a second start of the SAME session wiped a permission line Mizar had not read.
// FAILS BEFORE: after the second start the file held only that start.
import { describe, it, expect } from "vitest";

async function freshMod() {
  const url = new URL("../register.mjs", import.meta.url).href + `?t=${Math.random()}`;
  return import(url);
}

function harness(sessionId) {
  const handlers = {};
  const files = {};
  const sid = { id: sessionId };
  const $ = {
    session: { id: async () => sid.id },
    plugin: { root: "/mod" },
    fs: { write: async (p, text) => { files[p] = text; } },
  };
  return { handlers, files, sid, $, on: (ev, fn) => { handlers[ev] = fn; } };
}

const next = async (e) => e;
const events = (files, id) => (files[`/mod/out/${id}.jsonl`] ?? "").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).ev);

describe("B799 - a second session.start of the same session keeps what was buffered", () => {
  it("the permission line survives a repeated start", async () => {
    const { register } = await freshMod();
    const h = harness("s1");
    register(h.on);
    await h.handlers["session.start"](h.$, { source: "startup" }, next);
    await h.handlers["classic.PermissionRequest"](h.$, { tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "u1" }, next);
    await h.handlers["session.start"](h.$, { source: "startup" }, next);
    expect(events(h.files, "s1")).toEqual(["session.start", "permission", "session.start"]);
  });

  it("a start of a NEW session (a /clear) begins its own file", async () => {
    const { register } = await freshMod();
    const h = harness("s1");
    register(h.on);
    await h.handlers["session.start"](h.$, { source: "startup" }, next);
    await h.handlers["classic.PermissionRequest"](h.$, { tool_name: "Bash", tool_input: {}, tool_use_id: "u1" }, next);
    h.sid.id = "s2";
    await h.handlers["session.start"](h.$, { source: "clear" }, next);
    expect(events(h.files, "s2")).toEqual(["session.start"]);
    expect(events(h.files, "s1")).toEqual(["session.start", "permission"]);
  });
});
