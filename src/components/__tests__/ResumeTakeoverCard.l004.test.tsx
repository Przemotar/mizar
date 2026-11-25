// @vitest-environment jsdom
// L004 finding 10 (audit s853): the takeover card printed the backend's backticks raw.
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { withInlineCode } from "../session/ResumeList";

describe("L004 takeover card detail", () => {
  it("draws `name` as inline code, without the backticks", () => {
    const { container } = render(<p>{withInlineCode("A tmux session (succ-1) on socket `claude-successor` is running (pid 574).")}</p>);
    expect(container.textContent).toBe("A tmux session (succ-1) on socket claude-successor is running (pid 574).");
    expect(container.querySelector("code")?.textContent).toBe("claude-successor");
  });

  it("leaves text without backticks as it is", () => {
    const { container } = render(<p>{withInlineCode("No process on this machine holds this session id.")}</p>);
    expect(container.querySelector("code")).toBeNull();
    expect(container.textContent).toBe("No process on this machine holds this session id.");
  });
});
