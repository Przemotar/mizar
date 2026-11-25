// @vitest-environment jsdom
//
// B485 (owner 2026-11-08, screenshot: "how does this command expansion work - should it not be shown
// and rendered nicer?"; the maintainer's pick: as recommended). A prompt a plugin sends carries
// `origin: {kind: "plugin", name}` and starts "The <name> plugin sent a message:". It fell to
// "machinery" and wore the COMMAND EXPANSION strip; the terminal draws it as a prompt. Now it is a
// plugin's card: signed by the plugin, the prefix dropped, a long one folded.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { classifyUserTurn, LABELS, parsePluginPrompt } from "@/lib/user-turn-origin";
import { UserTextMessage, PLUGIN_PROMPT_FOLD_CHARS } from "@/components/claude/messages/UserTextMessage";

afterEach(cleanup);

const SHORT = "The gamma plugin sent a message:\nGo on with task 4; if you asked something, take the default and record it.";
const LONG = "The gamma plugin sent a message:\nThe next task is 7 of 26: close the gaps the judge found. " + "One more measured gap with its source. ".repeat(30);

describe("B485 - a plugin's prompt", () => {
  it("is classified as the plugin's, not machinery and not his", () => {
    const o = classifyUserTurn({ type: "user", origin: { kind: "plugin", name: "gamma" }, message: { content: SHORT } });
    expect(o.kind).toBe("plugin");
    expect(o.label).toBe(LABELS.plugin);
    // an injected row from a plugin (its /clear caveat) stays injected
    expect(classifyUserTurn({ isMeta: true, origin: { kind: "plugin", name: "gamma" } }).kind).toBe("injected");
  });

  it("reads the sender and drops Claude Code's prefix", () => {
    expect(parsePluginPrompt(SHORT)).toEqual({ name: "gamma", body: "Go on with task 4; if you asked something, take the default and record it." });
    expect(parsePluginPrompt("plain words")).toBeNull();
  });

  // B508: the record as measured (2.1.319) ends with Claude Code's note to the model - not the plugin's words
  it("drops Claude Code's closing note to the model, keeps a reworded one", () => {
    const NOTE = "This is how Claude Code surfaces a prompt a plugin submits between turns — it starts this turn in the user's place. Address the message above.";
    const measured = `The gamma plugin sent a message:\nHousekeeping before the next task: record any lesson. Then stop.\n\n${NOTE}`;
    expect(parsePluginPrompt(measured)).toEqual({ name: "gamma", body: "Housekeeping before the next task: record any lesson. Then stop." });
    const reworded = "The gamma plugin sent a message:\nGo on.\n\nClaude Code shows plugin prompts like this.";
    expect(parsePluginPrompt(reworded)?.body).toBe("Go on.\n\nClaude Code shows plugin prompts like this.");
  });

  it("draws the plugin's card, signed, without the prefix and without COMMAND EXPANSION", () => {
    render(<UserTextMessage text={SHORT} originLabel={LABELS.plugin} />);
    expect(screen.getByTestId("plugin-prompt-sender").textContent).toBe("From the gamma plugin");
    const body = screen.getByTestId("plugin-prompt-body").textContent ?? "";
    expect(body).toContain("Go on with task 4");
    expect(body).not.toContain("plugin sent a message");
    expect(document.body.textContent).not.toMatch(/command expansion/i);
    expect(screen.queryByTestId("plugin-prompt-toggle")).toBeNull();
  });

  it("folds a long prompt to its first lines; 'show all' opens it", () => {
    expect(LONG.length).toBeGreaterThan(PLUGIN_PROMPT_FOLD_CHARS);
    render(<UserTextMessage text={LONG} originLabel={LABELS.plugin} />);
    const body = screen.getByTestId("plugin-prompt-body");
    expect(body.style.maxHeight).not.toBe("");
    fireEvent.click(screen.getByTestId("plugin-prompt-toggle"));
    expect(screen.getByTestId("plugin-prompt-body").style.maxHeight).toBe("");
  });
});
