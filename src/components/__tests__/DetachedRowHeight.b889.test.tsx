// @vitest-environment jsdom
//
// B889: a background or other-window session with no last message drew its second line ("in
// background") in a one-line row, over the name of the row under it.

import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DetachedRowButton } from "@/components/sidebar/DetachedRow";
import { detachedRows } from "@/lib/detached-rows";

afterEach(cleanup);

it.each([null, "The last message."])("B889: the row has the two-line height with the last message %j", (lastLine) => {
  const now = Date.now();
  const row = detachedRows([{ session_uuid: "s1", cwd: "/mock/alpha", started_at: now - 60_000, claude_pid: 1, host_pid: 2, memory_bytes: null, exited: false, last_activity_ms: now }], [], new Set())[0]!;
  render(<DetachedRowButton row={row} color={() => "#888"} lastLine={lastLine} now={now} lit={false} />);
  const button = screen.getByTestId("background-session-open");
  expect(button.querySelector(".lc-detached-l2")).not.toBeNull();
  expect(button.classList.contains("has-act")).toBe(true);
});
