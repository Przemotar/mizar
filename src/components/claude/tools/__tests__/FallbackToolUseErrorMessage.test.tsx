// @vitest-environment jsdom
//
// Covers FallbackToolUseErrorMessage's error-normalisation + truncation: the various
// shapes a tool error arrives in (non-string, raw, <tool_use_error> wrapped, validation,
// pre-prefixed) and the >10-line "show more" toggle. Pure render (useState only).

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { FallbackToolUseErrorMessage } from "../FallbackToolUseErrorMessage";

afterEach(cleanup);

describe("FallbackToolUseErrorMessage (tool error render — T630 coverage)", () => {
  it("non-string result → generic 'Tool execution failed'", () => {
    const { container } = render(<FallbackToolUseErrorMessage result={[{ x: 1 }]} />);
    expect(container.textContent).toContain("Tool execution failed");
  });

  it("plain message gets an 'Error: ' prefix", () => {
    const { container } = render(<FallbackToolUseErrorMessage result="disk full" />);
    expect(container.textContent).toContain("Error: disk full");
  });

  it("an already-prefixed message is not double-prefixed", () => {
    const { container } = render(<FallbackToolUseErrorMessage result="Error: boom" />);
    expect(container.textContent).toContain("Error: boom");
    expect(container.textContent).not.toContain("Error: Error:");
  });

  it("maps an InputValidationError to a concise label (non-verbose)", () => {
    const { container } = render(
      <FallbackToolUseErrorMessage result="InputValidationError: bad arg" />,
    );
    expect(container.textContent).toContain("Invalid tool parameters");
  });

  it("extracts the inner text of a <tool_use_error> wrapper", () => {
    const { container } = render(
      <FallbackToolUseErrorMessage result="<tool_use_error>file not found</tool_use_error>" />,
    );
    expect(container.textContent).toContain("file not found");
    expect(container.textContent).not.toContain("tool_use_error");
  });

  it("truncates past 10 lines and expands on the show-more toggle", () => {
    const long = Array.from({ length: 15 }, (_, i) => `line${i}`).join("\n");
    const { container } = render(<FallbackToolUseErrorMessage result={`Error: ${long}`} />);
    // Tail lines are hidden until expanded.
    expect(container.textContent).not.toContain("line14");
    fireEvent.click(screen.getByText(/Show \+/));
    expect(container.textContent).toContain("line14");
  });
});
