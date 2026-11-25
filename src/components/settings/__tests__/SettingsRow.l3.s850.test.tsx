// @vitest-environment jsdom
//
// Audit L3 (s850): one key-value row in Settings. FAILS BEFORE: the whole row was mono when
// `mono` (Tool approval) and Inter otherwise (New sessions), and a row with an icon started its
// label 20 px to the right of a row without one - two label x positions in one list.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { FileText } from "lucide-react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Row } from "../primitives";

// B171: the row is drawn by `.lc-set-row` in shell.css (it was inline styles), so the checks read
// the classes and the rule instead of `style`.
const shell = readFileSync(join(__dirname, "..", "..", "..", "shell.css"), "utf8");
const rule = (sel: string) => {
  const i = shell.indexOf(`${sel} {`);
  return i < 0 ? "" : shell.slice(i, shell.indexOf("}", i));
};

afterEach(cleanup);

describe("L3: one key-value row", () => {
  it("the label is chrome text in every row; mono applies to the value only", () => {
    render(
      <>
        <Row label="path" value="C:/x/hook.py" icon={<FileText size={12} />} />
        <Row label="installed" value="yes" mono={false} />
      </>,
    );
    const labels = screen.getAllByTestId("settings-kv-label");
    const values = screen.getAllByTestId("settings-kv-value");
    for (const l of labels) {
      expect(l.style.fontFamily).toBe("");
      expect(l.classList.contains("is-mono")).toBe(false);
    }
    expect(values[0].classList.contains("is-mono")).toBe(true);
    expect(values[1].classList.contains("is-mono")).toBe(false);
    expect(rule(".lc-set-row > .value.is-mono")).toContain("var(--font-mono)");
  });

  it("the icon has a reserved slot, so labels line up with or without one", () => {
    render(
      <>
        <Row label="path" value="a" icon={<FileText size={12} />} />
        <Row label="installed" value="yes" />
      </>,
    );
    const rows = screen.getAllByTestId("settings-kv-row");
    for (const r of rows) {
      expect(r.className).toBe("lc-set-row");
      expect(r.children).toHaveLength(3);
    }
    expect(rule(".lc-set-row")).toContain("grid-template-columns: 16px 104px minmax(0, 1fr)");
  });

  it("an unread value still says unknown, never a falsy answer", () => {
    render(<Row label="path" value={null} />);
    expect(screen.getByTestId("settings-kv-value").textContent).toBe("unknown");
  });
});
