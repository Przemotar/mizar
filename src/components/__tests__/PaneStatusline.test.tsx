// @vitest-environment jsdom
//
// Covers PaneStatusline's wiring — the per-pane status bar (ctx% / credits / msg / model).
// The displayed values' math is unit-tested in statusline-bridge; this verifies the
// integration: the mount tick renders defaults, and a stream `system.init` event flows
// through to the model field. tauri invoke (git) + event listen are mocked.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

const h = vi.hoisted(() => ({ cb: null as ((e: unknown) => void) | null }));

// s804 — the mock answers PER COMMAND. It used to resolve EVERY invoke with a git status, so the
// first backend call added to this component (`cc_default_effort`, which returns a string) received
// an object, which React then tried to render as a child and the whole suite fell over. A mock that
// replies the same thing to every question is not a stand-in for the backend, it is a trap for the
// next call added.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: unknown) => {
    if (cmd === "git_status_dir") {
      return Promise.resolve({ branch: "main", modified: 0, added: 0, is_worktree: false });
    }
    // s845 L14: the command answers with the level AND its provenance (a per-model
    // `modelSettings` entry, or the top-level key). It used to return a bare string.
    if (cmd === "cc_default_effort") {
      // Mirrors the owner's own settings document: a per-model entry answers when a model is asked
      // for, the top-level key otherwise.
      const model = (args as { model?: string } | undefined)?.model;
      return Promise.resolve(
        model ? { level: "high", from_model: model } : { level: "high", from_model: null },
      );
    }
    if (cmd === "cc_default_model") return Promise.resolve("opus[1m]");
    return Promise.resolve(null);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_name: string, cb: (e: unknown) => void) => {
    h.cb = cb;
    return Promise.resolve(() => {});
  }),
}));

import { useLastRequestStore } from "@/stores/lastRequestStore";
import { PaneStatusline } from "../pane/PaneStatusline";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { EMPTY_CC_STATUS } from "@/lib/cc-statusline";
import type { Tab } from "@/stores/tabsStore";
import { act } from "@testing-library/react";
import { STORAGE_KEY as MODEL_MEMO_KEY, rememberSessionModel } from "@/lib/session-model-memo";
import { aliasTarget } from "@/generated/cc-capabilities";

/** T1898: what an alias names today, per the catalog the picker reads ("opus-5-5"). */
const resolved = (alias: string) => aliasTarget(alias)!.id.replace(/^claude-/, "");

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
};

afterEach(cleanup);
// s829 (#16 B): the chip now remembers the model a session was OBSERVED running, so every case
// that asserts the "nothing known yet" state has to start from an empty memo — several tests share
// the session id `s1`, and without this the observation one case makes leaks into the next.
beforeEach(() => {
  // B682: the last-request clock is one store too; a reply one case sees must not age the next
  useLastRequestStore.setState({ byKey: {} });
  try {
    window.localStorage.removeItem(MODEL_MEMO_KEY);
  } catch {
    /* storage unavailable — the memo is best-effort anyway */
  }
});

/** The model chip before any reply (audit L8, s850). */
const DASH = "default"; // R51: the model slot says "default" when no model is named

describe("PaneStatusline (per-pane status wiring — T630)", () => {
  // T1419 #28 (s701): was "opus-4-8 fallback" — the chip ASSERTED a specific model before a single
  // reply had arrived, so a pane could confidently name a model it wasn't running (the user saw
  // "opus-4-7" over a Fable 5 session). An unconfirmed value is prefixed "~".
  //
  // s804 (user-reported): the no-observation fallback used to be the literal string "auto" — the
  // launcher's sentinel for "pass no --model", not a model anyone runs, rendered on the bar as a
  // truncated `~au…`. It now falls back to what Claude Code's OWN settings say it will run, which
  // is a real answer to "what is this session about to use".
  // Audit L8 (s850): Claude Code's settings default is still the chip's SOURCE (its tooltip says
  // so), but the chip no longer prints it as the model - a Haiku pane read "~opus-5-5" before its
  // first turn. It shows a dash until a reply names the model.
  // T1898 (owner s853): a FRESH spawn with no --model runs exactly that settings default, and he
  // wants to see which model it is before the first turn - so it shows as `~model`, resolved. A
  // RESUMED session keeps the L8 dash (the settings default is not what a resume runs).
  it("a fresh spawn on Claude Code's default names that default as an unconfirmed ~model", async () => {
    const { findByText, container } = render(<PaneStatusline tab={TAB} />);
    const chip = await findByText(`~${resolved("opus")}[1m]`);
    expect(chip.getAttribute("title")).toContain("Claude Code's own settings will run");
    expect(chip.getAttribute("title")).toContain('alias "opus[1m]"');
    expect(container.textContent).not.toContain("auto");
  });

  it("a resumed session shows a dash, not Claude Code's settings default and never the 'auto' sentinel, before the first reply", async () => {
    const resumed: Tab = { ...TAB, overrides: { resume_uuid: "u-1" } };
    const { findByText, container } = render(<PaneStatusline tab={resumed} />);
    await new Promise((r) => setTimeout(r, 20)); // let cc_default_model land
    const chip = await findByText(DASH);
    expect(chip.getAttribute("title")).toContain("Claude Code's own settings will run");
    expect(container.textContent).not.toContain("opus");
    expect(container.textContent).not.toContain("opus-4-8");
    // T1820: no usage row yet is never a measured `0%`. B131 P7 (owner 2026-10-12): and no
    // "ctx ?" either - the field appears with its first figure.
    expect(container.textContent).not.toContain("ctx");
    expect(container.textContent).not.toContain("0%");
    // The sentinel must not reach the bar by any path — this is the regression the user hit.
    expect(container.textContent).not.toContain("auto");
  });

  // Owner principle 2026-09-28: a model chosen for this launch is the one the chip names before
  // the first reply (the spawn passed it with `--model`), not Claude Code's settings default.
  it("before the first reply names the model chosen for this launch, not Claude Code's default", async () => {
    const chosen: Tab = { ...TAB, overrides: { model: "sonnet" } };
    const { findByText, container } = render(<PaneStatusline tab={chosen} />);
    // T1898: the alias the spawn passed, resolved to the model it names today.
    expect(await findByText(`~${resolved("sonnet")}`)).toBeTruthy();
    expect(container.textContent).not.toContain("opus");
  });

  // No model chosen for this launch = no `--model`, so Claude Code's own settings default runs.
  // T1898: on a fresh spawn that default is shown, resolved, as an unconfirmed ~model.
  it("with no model chosen it shows Claude Code's own settings default as ~model until the first reply", async () => {
    const { findByText, container } = render(<PaneStatusline tab={TAB} />);
    expect(await findByText(`~${resolved("opus")}[1m]`)).toBeTruthy();
    expect(container.textContent).not.toContain("auto");
  });

  // T1419 #28: the PTY transport emits no system.init — the pane tails the transcript, whose
  // assistant messages carry the real model. That is the chip's source of truth now.
  it("takes the model from a transcript assistant message (the PTY truth path)", async () => {
    const { findByText } = render(<PaneStatusline tab={TAB} />);
    await findByText(DASH);
    act(() => {
      h.cb?.({
        payload: {
          type: "stdout",
          line: JSON.stringify({
            type: "assistant",
            message: {
              id: "m1",
              role: "assistant",
              model: "claude-fable-5",
              content: [],
              usage: { input_tokens: 10, output_tokens: 5 },
            },
          }),
        },
      });
    });
    // No "~" prefix: this is what the session actually answered with, not an intent.
    expect(await findByText("fable-5")).toBeTruthy();
  });

  // s825-fix2 C3: the perms chip must follow CC's own footer. In the sweep it read `ask` while the
  // session had cycled to plan mode — it was fed by JSONL `permission-mode` records that all said
  // `default` (3/3), and CC does not write the change there at all.
  it("shows the mode read from Claude Code's footer, not the spawn override", async () => {
    useCcStatusStore.getState().setStatus("s1", {
      ...EMPTY_CC_STATUS,
      permissionMode: "plan",
    });
    const { findByText } = render(
      <PaneStatusline
        tab={{ ...TAB, overrides: { permission: "bypassPermissions" } }}
        cliOptions={{
          permissionModes: ["default", "acceptEdits", "plan", "bypassPermissions"],
          effortLevels: ["high"],
          thinkingDisplays: [],
          models: ["haiku"],
          version: "2.1.263",
        }}
      />,
    );
    expect(await findByText("plan")).toBeTruthy();
    useCcStatusStore.getState().clearAll();
  });

  // B155 review finding 10: an effort nobody reported is not printed as a bare "?" - the field and
  // its separator are left out until a value is known.
  it("leaves an unknown effort out of the line", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(((cmd: string, args?: unknown) =>
      cmd === "cc_default_effort" ? Promise.resolve(null) : base(cmd, args as never)) as never);
    const { findByText, container } = render(
      <PaneStatusline
        tab={TAB}
        cliOptions={{ permissionModes: ["default", "plan"], effortLevels: ["low", "high"], thinkingDisplays: [], models: ["haiku"], version: "2.1.263" }}
      />,
    );
    await findByText("manual");
    expect(container.querySelector(".f-effort")).toBeNull();
    expect(container.querySelector(".model-label")?.textContent).not.toMatch(/\?/);
    vi.mocked(invoke).mockImplementation(base);
  });

  // s829 (#16 B) — THE WINDOW-RELOAD CASE, at the component level. A fresh mount has no live
  // source: CC has not repainted its statusline and the transcript feed starts at the next turn.
  // Before this fix the chip fell through to CC's GLOBAL default (mocked here as `opus[1m]`) and
  // named a model the session is not running; the owner measured it on a Haiku pane in s827.
  it("after a reload it shows the model the SESSION was observed running, not CC's global default", async () => {
    rememberSessionModel("s1", "claude-haiku-4-5-20251001");
    const { findByText, container } = render(<PaneStatusline tab={TAB} />);
    // The remembered value is an OBSERVATION, so it renders without the `~` intent marker.
    expect(await findByText("haiku-4-5-20251001")).toBeTruthy();
    expect(container.textContent).not.toContain("opus[1m]");
    expect(container.textContent).not.toContain("~haiku");
  });

  // s845 L14 point 2 - THE OWNER'S SCAR (08:48 screenshot, measured on `a171d5ad...jsonl`): he had
  // picked medium for this tab, then switched the model; Claude Code applied his per-model setting
  // and every assistant row said `high`, while the bar kept printing the stale intent `medium`.
  it("shows the effort the transcript reports, not the tab's older intent", async () => {
    const { findByText, container } = render(
      <PaneStatusline
        tab={{ ...TAB, overrides: { effort: "medium" } }}
        cliOptions={{
          permissionModes: ["default"],
          effortLevels: ["medium", "high"],
          thinkingDisplays: [],
          models: ["haiku"],
          version: "2.1.273",
        }}
      />,
    );
    // T1873 item 5: the statusline prints the short label ("med"), the same word as the subagent row.
    await findByText("med"); // nothing observed yet -> the intent is all there is
    act(() => {
      h.cb?.({
        payload: {
          type: "stdout",
          line: JSON.stringify({
            type: "assistant",
            effort: "high",
            perTurnEffort: null,
            message: {
              id: "m2",
              role: "assistant",
              model: "claude-opus-5",
              content: [],
              usage: { input_tokens: 10, output_tokens: 5 },
            },
          }),
        },
      });
    });
    expect(await findByText("high")).toBeTruthy();
    expect(container.textContent).not.toContain("med");
  });

  // s845 L14 point 2 - the four-minute hole: `/model claude-opus-5` landed at 06:44:37 and the next
  // assistant row (the chip's only other evidence) at 06:48:36. The command's confirmed answer is
  // an observation too.
  it("follows a /model change as soon as the command answers, before the next assistant turn", async () => {
    const { findByText } = render(<PaneStatusline tab={TAB} />);
    await findByText(DASH);
    const push = (content: string) =>
      act(() => {
        h.cb?.({
          payload: {
            type: "stdout",
            line: JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content } }),
          },
        });
      });
    push(
      "<command-name>/model</command-name>\n            <command-message>model</command-message>" +
        "\n            <command-args>claude-opus-5</command-args>",
    );
    push(
      "<local-command-stdout>Set model to `Opus 5` and saved as your default for new sessions</local-command-stdout>",
    );
    // No `~`: a command Claude Code confirmed is an observation, not an intent.
    expect(await findByText("opus-5")).toBeTruthy();
  });

  // s845 L14 point 2, the hover the card asks for: an effort with no reply behind it must say where
  // it came from. His `~/.claude/settings.json` carried `modelSettings.claude-opus-5.effortLevel`,
  // and that entry — not the top-level key — is what Claude Code applied on the switch.
  it("names the per-model setting the effort came from", async () => {
    const { findByTitle } = render(
      <PaneStatusline
        tab={TAB}
        cliOptions={{
          permissionModes: ["default"],
          effortLevels: ["medium", "high"],
          thinkingDisplays: [],
          models: ["haiku"],
          version: "2.1.273",
        }}
      />,
    );
    // The session answers on Opus 5, and that reply carries no effort of its own (Claude Code omits
    // the field on some rows) - so the bar falls back to settings, and it must fall back to the
    // entry for THIS model.
    act(() => {
      h.cb?.({
        payload: {
          type: "stdout",
          line: JSON.stringify({
            type: "assistant",
            message: {
              id: "m3",
              role: "assistant",
              model: "claude-opus-5",
              content: [],
              usage: { input_tokens: 10, output_tokens: 5 },
            },
          }),
        },
      });
    });
    const el = await findByTitle(/from your claude-opus-5 setting/);
    expect(el).toBeTruthy();
  });

  it("flows a stream system.init model through to the model field", async () => {
    const { findByText } = render(<PaneStatusline tab={TAB} />);
    await findByText(DASH); // initial — nothing known yet
    act(() => {
      h.cb?.({
        payload: {
          type: "stdout",
          line: JSON.stringify({ type: "system", subtype: "init", model: "sonnet-4-6", session_id: "s1" }),
        },
      });
    });
    expect(await findByText("sonnet-4-6")).toBeTruthy();
  });

  // T1645 acceptance 7 — THE FALLBACK EVENT. Claude Code can swap the model mid-session and says
  // so in a `system` record; that record used to hit StreamView's default arm and vanish, so the
  // chip kept naming the model the operator PICKED while the session ran another one.
  //
  // The fixture is a REAL line from this machine's corpus (2026-07-20, CC 2.1.2xx), trimmed to the
  // fields the bar reads — a real fallback cannot be provoked on demand.
  it("follows a model_consent_fallback: the chip names the model the session switched TO", async () => {
    const { findByText, container } = render(<PaneStatusline tab={TAB} />);
    await findByText(DASH);
    act(() => {
      h.cb?.({
        payload: {
          type: "stdout",
          line: JSON.stringify({
            type: "system",
            subtype: "model_consent_fallback",
            content:
              "Switched to Opus 4.8 (1M context) for this session · Fable 5 requires usage credits",
            level: "warning",
            originalModel: "claude-fable-5",
            fallbackModel: "claude-opus-4-8[1m]",
            persistedAsDefault: false,
            session_id: "s1",
          }),
        },
      });
    });
    expect(await findByText("opus-4-8[1m]")).toBeTruthy();
    expect(container.textContent).not.toContain("fable-5");
  });

  it("follows a model_refusal_fallback too — same swap, different trigger", async () => {
    const { findByText } = render(<PaneStatusline tab={TAB} />);
    await findByText(DASH);
    act(() => {
      h.cb?.({
        payload: {
          type: "stdout",
          line: JSON.stringify({
            type: "system",
            subtype: "model_refusal_fallback",
            content: "Fable 5's safeguards flagged this message. Switched to Opus 4.8.",
            level: "warning",
            trigger: "refusal",
            originalModel: "claude-fable-5",
            fallbackModel: "claude-opus-4-8",
            session_id: "s1",
          }),
        },
      });
    });
    expect(await findByText("opus-4-8")).toBeTruthy();
  });

  // T1645 acceptance 5, at the surface. The dropdown's OPTIONS live in a portal that renders only
  // once the menu is opened, so the option list is asserted where it is decided — the pure
  // `effortLevelsForModel` (src/__tests__/model-effort-scope.test.ts), on both sides of the app.
  // What is asserted HERE is the half the operator sees without clicking: a model Claude Code
  // lists no effort capability for must not have a LEVEL printed against it, because the session
  // is not running at one. Printing one there is the T1419 #28 class — a display inventing a fact.
  it("prints no effort level for a model that has no effort capability", async () => {
    const { container, findByText } = render(
      <PaneStatusline
        tab={{ ...TAB, overrides: { model: "claude-haiku-4-5", effort: "medium" } }}
        cliOptions={{
          permissionModes: ["default"],
          effortLevels: ["low", "medium", "high", "xhigh", "max"],
          thinkingDisplays: [],
          models: ["haiku-4-5"],
          version: "2.1.278",
        }}
      />,
    );
    expect(await findByText("n/a")).toBeTruthy();
    // The stale per-tab intent must not be the thing on screen.
    expect(container.querySelector(".f-effort")!.textContent).not.toContain("medium");
  });
});

// B276 (owner report 2026-10-22): after a resume the bar read `ctx 0%` until the first new turn.
// MEASURED on his transcript: Claude Code appends a `<synthetic>` "No response requested." row with
// all-zero usage on resume, the pane tails from the end, and that row replaced the transcript's seed.
describe("PaneStatusline — B276: a resumed pane keeps its seeded ctx through Claude Code's local row", () => {
  it("shows the seed, ignores the synthetic row, and switches to the first real reply", async () => {
    const { useResumeCtxStore } = await import("@/stores/resumeCtxStore");
    useResumeCtxStore.setState({ byTab: {} });
    useResumeCtxStore.getState().seed("tab-1", "u-1", 412_003);
    const resumed: Tab = { ...TAB, overrides: { resume_uuid: "u-1" } };
    const { container } = render(<PaneStatusline tab={resumed} />);
    const ctx = () => container.querySelector("[data-testid='statusline-ctx'] .val")?.textContent ?? "";
    await vi.waitFor(() => expect(ctx()).toContain("41%"));
    const send = (message: Record<string, unknown>) =>
      act(() => {
        h.cb?.({ payload: { type: "stdout", line: JSON.stringify({ type: "assistant", message }) } });
      });
    send({
      id: "syn",
      role: "assistant",
      model: "<synthetic>",
      content: [{ type: "text", text: "No response requested." }],
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });
    expect(ctx()).toContain("41%");
    expect(ctx()).not.toContain("0%");
    send({
      id: "m2",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [],
      usage: { input_tokens: 2, cache_creation_input_tokens: 3_000, cache_read_input_tokens: 496_998, output_tokens: 40 },
    });
    expect(ctx()).toContain("50%");
  });
});

// B838: a resumed session that has not answered here yet said "default" in the bar
// while the card above the conversation named the model its transcript ran on.
describe("PaneStatusline — B838: a resumed session's model before its first reply", () => {
  it("is its transcript's; a model he picked for this resume comes before it", async () => {
    const { useResumeCtxStore } = await import("@/stores/resumeCtxStore");
    useResumeCtxStore.setState({ byTab: {} });
    useResumeCtxStore.getState().seed("tab-1", "u-1", 412_003, null, "claude-haiku-4-5");
    const { findByText } = render(<PaneStatusline tab={{ ...TAB, overrides: { resume_uuid: "u-1" } }} />);
    await findByText("haiku-4-5");
    cleanup();
    const picked = render(<PaneStatusline tab={{ ...TAB, overrides: { resume_uuid: "u-1", model: "claude-sonnet-5" } }} />);
    await picked.findByText("~sonnet-5");
    useResumeCtxStore.setState({ byTab: {} });
  });
});

// B276 follow-ups (coordinator 2026-10-22): the synthetic row must not reset the `msg` age, and a
// resumed session's window comes from its own model before Claude Code's settings default.
describe("PaneStatusline — B276: a resumed pane's msg age and window", () => {
  const synthetic = {
    id: "syn",
    role: "assistant",
    model: "<synthetic>",
    content: [{ type: "text", text: "No response requested." }],
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  };
  const send = (message: Record<string, unknown>) =>
    act(() => {
      h.cb?.({ payload: { type: "stdout", line: JSON.stringify({ type: "assistant", message }) } });
    });

  it("the synthetic row leaves the msg age at the transcript's last message", async () => {
    const { useResumeCtxStore } = await import("@/stores/resumeCtxStore");
    useResumeCtxStore.setState({ byTab: {} });
    useResumeCtxStore.getState().seed("tab-1", "u-1", 412_003, Date.now() - 7 * 60_000, "claude-opus-5-5");
    const { container } = render(<PaneStatusline tab={{ ...TAB, overrides: { resume_uuid: "u-1" } }} />);
    const msg = () => container.querySelector(".f-msg")?.textContent ?? "";
    await vi.waitFor(() => expect(msg()).toContain("7m"));
    send(synthetic);
    await new Promise((r) => setTimeout(r, 20));
    expect(msg()).toContain("7m");
    expect(msg()).not.toMatch(/\b0s\b/);
  });

  it("a resumed Haiku session is measured against its own 200k window, not the opus[1m] default", async () => {
    const { useResumeCtxStore } = await import("@/stores/resumeCtxStore");
    useResumeCtxStore.setState({ byTab: {} });
    // this file's Claude Code settings default is "opus[1m]"
    useResumeCtxStore.getState().seed("tab-1", "u-1", 50_000, null, "claude-haiku-4-5");
    const { container } = render(<PaneStatusline tab={{ ...TAB, overrides: { resume_uuid: "u-1" } }} />);
    const ctx = () => container.querySelector("[data-testid='statusline-ctx'] .val")?.textContent ?? "";
    await new Promise((r) => setTimeout(r, 30)); // let cc_default_model land
    await vi.waitFor(() => expect(ctx()).toBe("25%"));
  });

  it("with no model of its own, a resumed session still falls back to the settings default", async () => {
    const { useResumeCtxStore } = await import("@/stores/resumeCtxStore");
    useResumeCtxStore.setState({ byTab: {} });
    useResumeCtxStore.getState().seed("tab-1", "u-1", 50_000, null, null);
    const { container } = render(<PaneStatusline tab={{ ...TAB, overrides: { resume_uuid: "u-1" } }} />);
    const ctx = () => container.querySelector("[data-testid='statusline-ctx'] .val")?.textContent ?? "";
    await vi.waitFor(() => expect(ctx()).toBe("5%"));
  });

  it("B338: with no status-line reading, the ctx tooltip names disableAllHooks as a cause", async () => {
    const { useResumeCtxStore } = await import("@/stores/resumeCtxStore");
    useResumeCtxStore.setState({ byTab: {} });
    useResumeCtxStore.getState().seed("tab-1", "u-1", 50_000, null, null);
    const { container } = render(<PaneStatusline tab={{ ...TAB, overrides: { resume_uuid: "u-1" } }} />);
    const field = () => container.querySelector("[data-testid='statusline-ctx']");
    await vi.waitFor(() => expect(field()).not.toBeNull());
    expect(field()!.getAttribute("title")).toContain("disableAllHooks: true");
  });
});
