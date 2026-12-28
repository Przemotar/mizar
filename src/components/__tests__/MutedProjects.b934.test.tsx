// @vitest-environment jsdom
// D0101 (B934, his pick 2026-12-28): a muted project's sessions stand in one folded Muted row, silent;
// only a question or a permission lights one. The rule is the project's one quiet rule (B433).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SessionInbox } from "@/components/sidebar/SessionInbox";
import type { DetachedRow } from "@/lib/detached-rows";
import { arrangeInbox, NO_MARKS } from "@/lib/sidebar-inbox";
import type { AttentionState } from "@/lib/attention-state";
import { quietSilences, useQuietRulesStore } from "@/lib/quiet-rules";
import { useAgentsStore } from "@/stores/agentsStore";
import { useInboxStore } from "@/stores/inboxStore";

const NOW = Date.now();
const st = (kind: AttentionState["kind"], why?: AttentionState["why"]): AttentionState => ({ kind, why, ageMs: 1000, label: kind, title: kind });
const row = (uuid: string, cwd: string, state: string): DetachedRow => ({ key: uuid, uuid, kind: "background", cwd, title: `${uuid} title`, state, lastActivityMs: NOW - 1000, startedAt: NOW - 5000 });
const names = () => [...document.querySelectorAll("[data-session-id]")].map((e) => e.getAttribute("data-session-id"));
const button = (uuid: string, id: string) => document.querySelector(`[data-session-id="${uuid}"] [data-testid="${id}"]`)!;

beforeEach(() => {
  window.localStorage.clear();
  useQuietRulesStore.setState({ byProject: {} });
  useInboxStore.setState({ undo: null, closes: [], closing: {}, settled: {}, open: { working: true, old: false, settled: false, muted: false } });
  useAgentsStore.setState({ agents: [{ id: "alpha", label: "alpha", working_dir: "/mock/alpha" }] } as never);
});
afterEach(cleanup);

describe("B934 the rule", () => {
  it("only a question speaks; the quota line is no project's", () => {
    const silent = (e: Parameters<typeof quietSilences>[1]) => quietSilences({ mode: "muted" }, e, NOW);
    expect([silent("turn_done"), silent("worker_done"), silent("error"), silent("decision"), silent("quota")]).toEqual([true, true, true, false, false]);
  });

  it("a muted row lights only when it asks; a pin still holds it on top", () => {
    const rows = [
      { key: "ask", attention: st("needs-you", "decision"), seenAt: 0, muted: true },
      { key: "done", attention: st("needs-you", "your-turn"), seenAt: 0, muted: true },
      { key: "failed", attention: st("error"), seenAt: 0, muted: true },
      { key: "works", attention: st("working"), seenAt: 0, muted: true },
      { key: "old", attention: st("quiet"), seenAt: 0, muted: true, idleMs: 9 * 24 * 3600_000 },
      { key: "pin", attention: st("quiet"), seenAt: 0, muted: true, pinned: true },
    ];
    const l = arrangeInbox(rows, NO_MARKS, NOW);
    expect(l.back.map((r) => r.key)).toEqual(["ask"]);
    expect(l.muted.map((r) => r.key)).toEqual(["done", "failed", "works", "old"]);
    expect(l.pinned.map((r) => r.key)).toEqual(["pin"]);
    expect([l.working, l.seen, l.old]).toEqual([[], [], []]);
  });
});

describe("B934 the list", () => {
  const rows = [row("a1", "/mock/alpha", "done"), row("a2", "/mock/alpha/.claude/worktrees/run-1", "working"), row("a3", "/mock/alpha", "needs-you"), row("b1", "/mock/beta", "done")];

  it("mutes the whole project from one row, its worktrees too, and Undo brings it back", () => {
    render(<SessionInbox rows={[]} color={() => "#888888"} detached={rows} />);
    expect(names()).toHaveLength(4);
    fireEvent.click(button("a1", "inbox-mute"));
    expect(names().sort()).toEqual(["a3", "b1"]);
    expect(screen.getByTestId("inbox-fold-muted").textContent).toContain("Muted2");
    fireEvent.click(screen.getByTestId("inbox-fold-muted"));
    expect(document.querySelector('[data-session-id="a1"]')!.className).toContain("is-muted");
    expect(document.querySelector('[data-session-id="a3"]')!.className).not.toContain("is-muted");
    fireEvent.click(screen.getByTestId("inbox-undo-button"));
    expect(screen.queryByTestId("inbox-fold-muted")).toBeNull();
    expect(names()).toHaveLength(4);
  });

  it("a folder no project holds is muted by itself, and the rule outlives a restart", () => {
    render(<SessionInbox rows={[]} color={() => "#888888"} detached={rows} />);
    fireEvent.click(button("b1", "inbox-mute"));
    expect(names().sort()).toEqual(["a1", "a2", "a3"]);
    expect(Object.values(JSON.parse(window.localStorage.getItem("cl-quiet-rules-v1")!))).toEqual([{ mode: "muted" }]);
  });
});
