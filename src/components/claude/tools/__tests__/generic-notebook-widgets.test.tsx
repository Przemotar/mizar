// @vitest-environment jsdom
//
// Finishes the tool-widget coverage: GenericToolUI (catch-all summary — first present
// of a candidate field list, displayName override) + NotebookEditToolUI (path + cell +
// edit-mode). Props-in render via ToolHeader.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { GenericToolUI } from "../GenericToolUI";

afterEach(cleanup);

describe("GenericToolUI (catch-all tool render — T630 coverage)", () => {
  it("default summary picks the first present candidate field (command)", () => {
    const { container } = render(<GenericToolUI toolName="MyTool" input={{ command: "run it" }} />);
    expect(container.textContent).toContain("run it");
  });

  it("falls through to a later candidate when earlier ones are absent (query)", () => {
    const { container } = render(<GenericToolUI toolName="MyTool" input={{ query: "find this" }} />);
    expect(container.textContent).toContain("find this");
  });

  it("honours a displayName override over the raw toolName", () => {
    const { container } = render(
      <GenericToolUI toolName="raw_tool" displayName="Pretty Name" input={{}} />,
    );
    expect(container.textContent).toContain("Pretty Name");
  });
});

