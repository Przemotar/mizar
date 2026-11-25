// @vitest-environment jsdom
//
// T1741 (s830) — the three states of the resume guard's card.
//
// The user hit the old card live: he closed the terminal window he had been typing in, clicked
// Resume, and got "Session failed to start" with a Restart button that could only be refused again.
// Nothing had failed. The backend now sends three DIFFERENT verdicts, and the card must offer a
// different way out for each — that mapping is the contract pinned here:
//   BUSY: → another window is mid-turn. NO override (two writers in one turn is the s690 clobber).
//   IDLE: → another window waits for his reply. Warning + ONE override button (his informed risk).
//   OCCUPIED:/RUNNING: → the registry could not be read; the old 30-min rule, override available.
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { RecoveryToast } from "../pane/RecoveryToast";
import { classifyRefusal } from "@/lib/refusal";

const BUSY =
  'BUSY: session "alpha-01" is working in another window (interactive/cli, pid 5679) — busy for 2min. ' +
  "Answer it there, or wait until the turn ends. Two processes writing one transcript mid-turn " +
  "overwrite each other's work, so there is no override here.";
const IDLE =
  'IDLE: session "alpha-01" is waiting for your reply in another window (pid 5679, idle 10min). ' +
  "That process is still alive: if you type anything THERE after resuming here, the two will write " +
  "over each other's transcript. Resume here only if you are done with that window.";
const FALLBACK =
  "RUNNING: session S690 has not finished — it was active 2min ago, so there is nothing to resume. " +
  " — NOTE: no session registry (~/.claude/sessions) is readable here, so I cannot check whether " +
  "that process is actually alive; this verdict is the 30-minute idle rule.";

afterEach(cleanup);

function toast(errorMessage: string, onSpawnAnyway = vi.fn()) {
  render(
    <RecoveryToast
      status="error"
      errorMessage={errorMessage}
      onSpawnAnyway={onSpawnAnyway}
      onRestart={vi.fn()}
      onClose={vi.fn()}
      onDismiss={vi.fn()}
    />,
  );
  return onSpawnAnyway;
}

describe("classifyRefusal — the prefix IS the contract between backend and card", () => {
  it("maps each backend prefix to its own kind, and a crash to none", () => {
    expect(classifyRefusal(BUSY)).toBe("busy");
    expect(classifyRefusal(IDLE)).toBe("idle");
    expect(classifyRefusal(FALLBACK)).toBe("override");
    expect(classifyRefusal("OCCUPIED: …")).toBe("override");
    expect(classifyRefusal("spawn failed: claude not found")).toBeNull();
    expect(classifyRefusal(undefined)).toBeNull();
  });
});

describe("RecoveryToast — T1741 resume guard states", () => {
  it("BUSY: no override at all — the only honest actions are answer it there or close the pane", () => {
    toast(BUSY);
    expect(screen.getByText(/Session is working in another window/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /anyway/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close pane" })).toBeTruthy();
    // the facts the operator needs to go find that window
    expect(screen.getByText(/pid 5679/)).toBeTruthy();
    expect(screen.getByText(/busy for 2min/)).toBeTruthy();
  });

  it("IDLE: the warning names the risk and offers exactly one override", () => {
    const onSpawnAnyway = toast(IDLE);
    // the headline says the state, not "failed" — nothing failed (the s830 complaint)
    expect(screen.getByText(/Session open in another window/i)).toBeTruthy();
    expect(screen.getByText(/still alive/)).toBeTruthy();
    const btn = screen.getByRole("button", { name: /Resume here anyway/i });
    fireEvent.click(btn);
    expect(onSpawnAnyway).toHaveBeenCalledTimes(1);
    // amber, not red: the colour says "your call" before the words do
    expect(document.querySelector('[data-refusal-kind="idle"]')).toBeTruthy();
  });

  it("fallback: says out loud that it could not check the process, and keeps the override", () => {
    toast(FALLBACK);
    expect(screen.getByText(/30-minute idle rule/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Spawn anyway/i })).toBeTruthy();
  });

  it("a RUNNING refusal no longer offers the Restart that could only be refused again (s830 bug)", () => {
    toast("RUNNING: session S690 has not finished — there is nothing to resume.");
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    expect(screen.getByRole("button", { name: /Spawn anyway/i })).toBeTruthy();
  });

  it("an ordinary crash still says 'failed to start' and still gets Restart", () => {
    toast("spawn failed: claude not found");
    expect(screen.getByText(/Session failed to start/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
  });
});

// T1751 item 4 (s832) - photographed on the production smoke: the BUSY banner was an OVERLAY
// (`position: absolute; bottom: 12` inside the transcript scroller) and it covered the very
// transcript text the operator was scrolling to read. The fix is placement, so placement is what
// this pins: a row that takes its own space, in no refusal state an overlay.
describe("the refusal banner is a ROW, never an overlay over the transcript", () => {
  for (const [name, message] of [
    ["busy", BUSY],
    ["idle", IDLE],
    ["override", FALLBACK],
    ["crash", "spawn failed: claude not found"],
  ] as const) {
    it(`${name}: not absolutely positioned, and it still offers its dismiss`, () => {
      toast(message);
      const banner = screen.getByTestId("refusal-banner");
      expect(banner.style.position).not.toBe("absolute");
      expect(banner.style.position).not.toBe("fixed");
      // An overlay pins itself to the container edges; a row must not.
      expect(banner.style.bottom).toBe("");
      expect(banner.style.left).toBe("");
      expect(banner.style.right).toBe("");
      expect(banner.style.zIndex).toBe("");
      // Dismissible (card wording): the x is still there in every state.
      expect(screen.getByTitle(/Hide \(session stays in error state\)/)).toBeTruthy();
    });
  }
});
