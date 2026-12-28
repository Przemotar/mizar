// @vitest-environment jsdom
// The rest of the independent review of the cards (28.12, points 5, 7-14): what a key, a fold or the next screen of the new
// card must never send, and the answers it lost.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { isFreeTextOption, type AuqMenu } from "@/lib/pty-auq";
import type { FeedbackTuiScreen } from "@/lib/pty-feedback-tui";
import type { PluginTuiScreen } from "@/lib/pty-plugin-tui";
import { FeedbackTuiCard } from "../FeedbackTuiCard";
import { PluginTuiCard } from "../PluginTuiCard";
import { PtyAuqPrompt } from "../PtyAuqPrompt";
import { noteTyping } from "../ask/use-card-motion";

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const question = (header: string, labels: string[], extra: Partial<AuqMenu> = {}): AuqMenu => ({ header, multiSelect: false, tabTitles: null, options: labels.map((label, i) => ({ index: i + 1, label, selected: i === 0 })), ...extra });
const spies = () => ({ onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn(), onMove: vi.fn() });
const card = () => screen.getByTestId("pty-auq-card");
const own = () => screen.getByPlaceholderText(/Your own answer/) as HTMLInputElement;

describe("the question card", () => {
  it("a key right after typing in the message box is not an answer", () => {
    vi.useFakeTimers();
    noteTyping(); // the box went away in the same step: the keys are on the page now
    const s = spies();
    render(<PtyAuqPrompt menu={question("Go on?", ["Yes", "No"])} {...s} />);
    fireEvent.keyDown(card(), { key: "Enter" });
    fireEvent.keyDown(card(), { key: "1" });
    expect(s.onSelect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(800);
    fireEvent.keyDown(card(), { key: "1" });
    expect(s.onSelect).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("a held digit answers nothing, Ctrl with one neither", () => {
    const s = spies();
    render(<PtyAuqPrompt menu={question("Go on?", ["Yes", "No"])} {...s} />);
    fireEvent.keyDown(card(), { key: "1", repeat: true });
    fireEvent.keyDown(card(), { key: "1", ctrlKey: true });
    expect(s.onSelect).not.toHaveBeenCalled();
  });

  it("words written for one question stay with it", () => {
    const labels = ["A", "B", "Type something."];
    const { rerender } = render(<PtyAuqPrompt menu={question("First?", labels)} {...spies()} />);
    fireEvent.change(own(), { target: { value: "for the first" } });
    rerender(<PtyAuqPrompt menu={question("Second?", labels)} {...spies()} />);
    expect(own().value).toBe("");
    rerender(<PtyAuqPrompt menu={question("First?", labels)} {...spies()} />);
    expect(own().value).toBe("for the first");
  });

  it("Submit takes the written words along", () => {
    const s = spies();
    render(<PtyAuqPrompt menu={question("Which?", ["A", "Type something."], { multiSelect: true })} {...s} />);
    fireEvent.change(own(), { target: { value: "mine" } });
    fireEvent.click(screen.getByTestId("pty-auq-submit"));
    expect(s.onSubmitText).toHaveBeenCalledExactlyOnceWith(1, "mine");
    expect(s.onSubmit).toHaveBeenCalledOnce();
  });

  it("an answer of Claude's that begins like the own-text row can be chosen", () => {
    expect(["Other database", "Otherwise stop"].map(isFreeTextOption)).toEqual([false, false]);
    expect(["Type something.", "Type something else", "Other", "Other - describe it"].map(isFreeTextOption)).toEqual([true, true, true, true]);
  });

  it("the keys come back to the card when the row that had them is gone", () => {
    const { rerender } = render(<PtyAuqPrompt menu={question("One?", ["A", "B", "C"])} {...spies()} />);
    screen.getAllByTestId("pty-auq-option")[2]!.focus();
    rerender(<PtyAuqPrompt menu={question("Two?", ["A"])} {...spies()} />);
    expect(document.activeElement).toBe(card());
  });

  it("a look at another preview is not lost while the last one is still being drawn", () => {
    const s = spies();
    const m = question("Which?", ["A", "B", "C"]);
    m.options[0]!.preview = "a";
    render(<PtyAuqPrompt menu={m} busy {...s} />);
    fireEvent.click(screen.getAllByTestId("pty-auq-option")[2]!);
    expect(s.onMove).toHaveBeenCalledExactlyOnceWith(2);
  });
});

describe("/plugin and /feedback", () => {
  const plugins = (labels: string[]): PluginTuiScreen => ({ tabs: [], rows: labels.map((label, i) => ({ index: i + 1, label, selected: i === 0 })), heading: null }) as unknown as PluginTuiScreen;

  it("folded, Enter only brings the card back; Enter on Back is Back's; the next screen starts on its own row", () => {
    const onSelect = vi.fn();
    const onBack = vi.fn();
    const { rerender } = render(<PluginTuiCard screen={plugins(["a", "b"])} onSelect={onSelect} onBack={onBack} />);
    const frame = () => screen.getByTestId("plugin-tui-card");
    fireEvent.click(screen.getByTestId("pty-auq-fold"));
    fireEvent.keyDown(frame(), { key: "Enter" });
    expect(frame().dataset.collapsed).toBe("0");
    fireEvent.keyDown(screen.getByTestId("plugin-tui-back"), { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(frame(), { key: "ArrowDown" });
    rerender(<PluginTuiCard screen={plugins(["Install", "Details"])} onSelect={onSelect} onBack={onBack} />);
    fireEvent.keyDown(frame(), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("'Discard?' pressed on one draft never discards another", () => {
    const onDiscard = vi.fn();
    const review = (what: string) => ({ kind: "review", fields: [{ name: "Title", value: what }], details: "", notes: [], sendSelected: true }) as unknown as FeedbackTuiScreen;
    const props = { onOpen: vi.fn(), onDiscard, onSend: vi.fn(), onChange: vi.fn(), onSubmitText: vi.fn(), onBack: vi.fn() };
    const { rerender } = render(<FeedbackTuiCard screen={review("A")} {...props} />);
    fireEvent.click(screen.getByTestId("feedback-tui-discard"));
    rerender(<FeedbackTuiCard screen={review("B")} {...props} />);
    fireEvent.click(screen.getByTestId("feedback-tui-discard"));
    expect(onDiscard).not.toHaveBeenCalled();
  });
});
