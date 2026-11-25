// @vitest-environment jsdom
//
// B585 (13) (readers audit 2026-11-20): one look for an in-pane card's commit action. B236 F8 (critic
// finding, owner's verdict 2026-10-19 "fix everything"): a commit button drawn in the main window is
// the neutral primary, honey stays in floating dialogs. The cards had the review step's "Submit
// answers" as a plain row and a filled "Back (Esc)" on the /plugin card; a way back stays quiet.

import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, cleanup } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { PluginTuiCard } from "../prompts/PluginTuiCard";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

const noop = () => {};
const commits = (root: HTMLElement) => [...root.querySelectorAll(".lc-auq-btn:not([data-variant])")].map((b) => b.textContent);

describe("B585 (13) - one neutral-primary commit button per in-pane card", () => {
  it("the review step commits with Submit answers, Cancel is quiet; /plugin's Back is quiet; the pane rule keeps them neutral", () => {
    const review: AuqMenu = {
      header: "",
      options: [
        { index: 1, label: "Submit answers", selected: true },
        { index: 2, label: "Cancel", selected: false },
      ],
      tabTitles: ["Size", "Shape"],
      multiSelect: false,
      review: [{ question: "Which size?", answer: "Large" }],
    };
    const a = render(<PtyAuqPrompt menu={review} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(commits(a.container)).toEqual(["Submit answers"]);
    expect(a.container.querySelector(".lc-auq-option")).toBeNull();
    cleanup();

    const b = render(
      <PluginTuiCard
        screen={{ tabs: [], heading: "Discover plugins (1/3)", rows: [{ index: 1, label: "alpha · mock", selected: true }], scopeMenu: false }}
        onSelect={noop}
        onBack={noop}
      />,
    );
    expect(commits(b.container)).toEqual([]);

    // B236 F8: the in-pane commit is the neutral primary, not the floating dialogs' honey.
    const css = readFileSync(join(__dirname, "..", "..", "shell.css"), "utf8");
    expect(css).toMatch(/\.lc-pane \.lc-auq-btn:not\(\[data-variant\]\):not\(:disabled\)/);
  });
});
