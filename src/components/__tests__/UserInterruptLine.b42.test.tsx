// @vitest-environment jsdom
//
// B42 (owner report 2026-10-01 11:16): `[Request interrupted by user for tool use]` - Claude Code's
// record of a declined tool call - was drawn as a "COMMAND EXPANSION" card, as if a command had
// been run. It is a quiet interrupt line now, like the assistant side's.
//
// FAILS BEFORE: the card with the "command expansion" badge rendered.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { UserTextMessage } from "../claude/messages/UserTextMessage";

afterEach(() => cleanup());

describe("B42 - Claude Code's interrupt marker", () => {
  it("THE CASE: a declined tool call is an interrupt line, not a command card", () => {
    render(<UserTextMessage text="[Request interrupted by user for tool use]" originLabel="command expansion" />);
    // B250 A9: a decline in plain words, muted - not an error
    const line = screen.getByTestId("user-interrupt-line");
    expect(line.textContent).toContain("Declined by you");
    expect((line.firstElementChild as HTMLElement).style.color).toBe("var(--fg-muted)");
    expect(screen.queryByText("command expansion")).toBeNull();
  });

  it("a plain Esc interrupt reads the same, without the tool note", () => {
    render(<UserTextMessage text="[Request interrupted by user]" originLabel="command expansion" />);
    const line = screen.getByTestId("user-interrupt-line").textContent ?? "";
    expect(line).toContain("Interrupted by user");
    expect(line).not.toContain("declined");
  });

  it("B324: after a call stopped by Esc while it ran, the tool-use form reads as an interrupt", () => {
    render(<UserTextMessage text="[Request interrupted by user for tool use]" stoppedCall />);
    const line = screen.getByTestId("user-interrupt-line");
    expect(line.textContent).toContain("Interrupted by user");
    expect(line.textContent).not.toContain("Declined");
    expect((line.firstElementChild as HTMLElement).style.color).toBe("var(--lc-error)");
  });

  it("the operator quoting the marker inside a message keeps the message", () => {
    render(<UserTextMessage text="why did I get [Request interrupted by user] there?" />);
    expect(screen.queryByTestId("user-interrupt-line")).toBeNull();
  });
});
