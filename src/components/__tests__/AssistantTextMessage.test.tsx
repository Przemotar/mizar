// @vitest-environment jsdom
//
// Component test for AssistantTextMessage (session 234) — focuses on the error-case
// rendering (incl. the credit-balance-too-low message, relevant to a
// credit-sensitive user) + the long-API-error collapse/expand. Markdown +
// MessageRow are mocked to isolate the dispatch logic.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { AssistantTextMessage } from "../claude/messages/AssistantTextMessage";

vi.mock("../claude/Markdown", () => ({ Markdown: ({ children }: { children: string }) => <span>{children}</span> }));
vi.mock("../claude/MessageRow", () => ({ MessageRow: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/lib/copy-to-clipboard", () => ({ copyToClipboard: vi.fn().mockResolvedValue(true) }));

afterEach(cleanup);

const base = { addMargin: false, shouldShowDot: true, verbose: false };

describe("AssistantTextMessage error rendering", () => {
  it("renders nothing for empty text", () => {
    const { container } = render(<AssistantTextMessage text="" {...base} />);
    expect(container.firstChild).toBeNull();
  });

  it("maps prompt-too-long to a context-limit message", () => {
    render(<AssistantTextMessage text="Prompt is too long." {...base} />);
    expect(screen.getByText(/Context limit reached/)).toBeTruthy();
  });

  it("B53: maps Claude Code 2.1.28x's 'Prompt is too long' (no period) to the context-limit message", () => {
    render(<AssistantTextMessage text="Prompt is too long" {...base} />);
    expect(screen.getByText(/Context limit reached · \/compact or \/clear to continue/)).toBeTruthy();
    expect(screen.queryByText("Prompt is too long")).toBeNull();
  });

  it("maps credit-balance-too-low to a billing message (credit-sensitive)", () => {
    render(<AssistantTextMessage text="Credit balance is too low" {...base} />);
    expect(screen.getByText(/Credit balance too low/)).toBeTruthy();
    expect(screen.getByText(/billing/)).toBeTruthy();
  });

  it("renders user-abort as an interrupted note", () => {
    render(<AssistantTextMessage text="Interrupted by user" {...base} />);
    expect(screen.getByText(/Interrupted by user/)).toBeTruthy();
  });

  it("collapses a long API error and expands on click", () => {
    const longErr = "API Error: " + "x".repeat(1200);
    render(<AssistantTextMessage text={longErr} {...base} />);
    const toggle = screen.getByText("Show full error");
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByText("Collapse")).toBeTruthy();
  });

  it("renders normal prose through the markdown path (copy-md affordance present)", () => {
    render(<AssistantTextMessage text="an ordinary answer" {...base} />);
    expect(screen.getByText("an ordinary answer")).toBeTruthy();
    // B164: two icon buttons over the last line, Markdown and plain text (B87: both in view).
    expect(screen.getByLabelText("Copy as Markdown")).toBeTruthy();
    expect(screen.getByLabelText("Copy as plain text")).toBeTruthy();
    expect(screen.queryByTitle("More copy options")).toBeNull();
  });
});
