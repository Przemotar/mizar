// @vitest-environment jsdom
//
// s837 point 15 (owner, screenshot 07:29): a message to a worker rendered as "🔧 Used" with the
// row `→ Message to general-purpose · <task>  Amendment to point 3…` and the body cut off.
// Three defects, three fixes:
//   (a) it was collected into an action group, so the round-3 DispatchFold was two clicks away -
//       SendMessage joins the inline tools (lib/inline-tools.ts);
//   (b) `→` reached the screen literally: a JSX string ATTRIBUTE does not process backslash
//       escapes (icon="→"), while the expression form does. The gate below catches the class;
//   (c) the body was truncated with no way to open it - the fold's click shows the full markdown.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { SendMessageToolUI } from "@/components/claude/tools/SendMessageToolUI";

afterEach(cleanup);

const BODY =
  "Amendment to point 3 from the owner (s837, 07:25) - no other change to your batch.\n\n" +
  "Next to the file NAME in every Created / Updated / Wrote row, add a small explicit open " +
  "affordance that opens the existing file-preview drawer for that path immediately.";

describe("s837 point 15 — the message to a worker is a card, not a 'Used' row", () => {
  it("no 'Used', a real arrow, and the whole body after one click", () => {
    render(
      <SendMessageToolUI
        input={{ to: "a834abcd", message: BODY }}
        result={{
          content: JSON.stringify({ success: true, message: "Message queued for delivery." }),
          isError: false,
        }}
      />,
    );
    const card = screen.getByTestId("dispatch-fold");
    expect(card.textContent).not.toContain("Used");
    expect(card.textContent).not.toContain("\\u");
    // Audit M3 (s850): the arrow is the lucide ArrowRight icon, not a text glyph.
    expect(screen.getByTestId("dispatch-fold-header").querySelector("svg.lucide-arrow-right")).not.toBeNull();
    expect(screen.getByTestId("dispatch-fold-status").textContent).toContain("Message queued");

    expect(screen.queryByTestId("dispatch-fold-body")).toBeNull();
    fireEvent.click(screen.getByTestId("dispatch-fold-toggle"));
    expect(screen.getByTestId("dispatch-fold-body").textContent).toContain("file-preview drawer");
  });
});

// The class, not the one row: a `\uXXXX` (or `\n`, `\t`) escape written inside a JSX string
// ATTRIBUTE or as JSX TEXT is printed verbatim by React. Both forms are banned; the expression
// form (`icon={"→"}`) and plain JS strings are unaffected.
describe("gate — no backslash escape reaches the screen as text", () => {
  const SRC = resolve(__dirname, "../..");

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === "node_modules" || entry === "generated" || entry === "__tests__") continue;
        walk(full, out);
      } else if (entry.endsWith(".tsx")) {
        out.push(full);
      }
    }
    return out;
  }

  it("no JSX attribute or text node carries a literal \\u / \\n / \\t escape", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const source = readFileSync(file, "utf8");
      source.split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        // a JSX attribute written as a quoted string: name="...ሴ..."
        const attr = /\s[a-zA-Z-]+="[^"]*\\[unt][^"]*"/.test(line);
        // JSX text: strip every quoted segment (those are real JS strings, where the escape
        // works) - an escape still standing afterwards is being rendered verbatim.
        const bare = line
          .replace(/"(?:[^"\\]|\\.)*"/g, "")
          .replace(/'(?:[^'\\]|\\.)*'/g, "")
          .replace(/`(?:[^`\\]|\\.)*`/g, "");
        const text = /\\u[0-9a-fA-F]{4}/.test(bare);
        if (attr || text) offenders.push(`${file.slice(SRC.length + 1)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});
