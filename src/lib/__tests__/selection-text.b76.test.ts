// @vitest-environment jsdom
//
// B76 (owner report 2026-10-06 19:43) - a selection copied from a rendered reply lost its numbers,
// bullets: list markers are CSS, so the plain-text copy had none. B87 (owner 2026-10-09): the copy is
// PLAIN text - the markers stay, the Markdown marks do not. The DOM below is the shape Markdown.tsx renders.

import { describe, it, expect, beforeEach } from "vitest";
import { selectionPlainText } from "@/lib/selection-text";

const REPLY = `
<div class="msg">
  <p>Ready message:</p>
  <blockquote><p><em>Two things.</em></p></blockquote>
  <ol start="1">
    <li>Remove from <code>memory/rules/ui.md</code> the rules about <strong>form</strong>.</li>
    <li>A new lab project: <strong>a context map</strong>. For each file:
      <ul>
        <li><strong><em>How it loads:</em></strong> always at start, on demand, skill.</li>
        <li><strong><em>How many tokens:</em></strong> exactly, or marked as an estimate.</li>
      </ul>
    </li>
    <li>First check what <code>/context</code> already shows.</li>
  </ol>
  <div data-code-block="" data-language="ts">
    <div style="user-select: none">ts</div>
    <button type="button">Copy</button>
    <pre data-code-body=""><code>const a = 1;
const b = 2;</code></pre>
  </div>
  <div class="lc-collapse"><div class="lc-collapse-inner">HIDDEN intermediate text</div></div>
  <p>Done <a href="https://example.com/x">here</a>.</p>
</div>`;

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("div");
  root.innerHTML = REPLY;
  document.body.appendChild(root);
});

function textNode(contains: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue!.includes(contains)) return n as Text;
  throw new Error(`no text node with ${contains}`);
}

function select(fromText: string, fromOffset: number, toText: string, toEnd = true): Range {
  const r = document.createRange();
  r.setStart(textNode(fromText), fromOffset);
  const end = textNode(toText);
  r.setEnd(end, toEnd ? end.nodeValue!.length : 0);
  return r;
}

function whole(): Range {
  const r = document.createRange();
  r.selectNodeContents(root.querySelector(".msg")!);
  return r;
}

describe("B76 / B87 - the copied selection keeps its structure, as plain text", () => {
  it("the whole reply: numbers and nested bullets kept, no Markdown marks", () => {
    const md = selectionPlainText(whole(), root)!;
    expect(md).toContain("Two things.");
    expect(md).not.toMatch(/[*_`>#]/);
    expect(md).toContain("1. Remove from memory/rules/ui.md the rules about form.");
    expect(md).toContain("2. A new lab project: a context map. For each file:");
    expect(md).toContain("\n   - How it loads: always at start, on demand, skill.");
    expect(md).toContain("\n   - How many tokens: exactly, or marked as an estimate.");
    expect(md).toContain("3. First check what /context already shows.");
    expect(md).toContain("\n\nconst a = 1;\nconst b = 2;\n\n");
    expect(md).toContain("Done here.");
  });

  it("leaves out what is not on screen or not content", () => {
    const md = selectionPlainText(whole(), root)!;
    expect(md).not.toContain("HIDDEN");
    expect(md).not.toContain("Copy");
    expect(md).not.toMatch(/^ts$/m);
  });

  it("a selection starting in the middle of the list keeps the real numbers", () => {
    const md = selectionPlainText(select("A new lab project", 2, "already shows"), root)!;
    expect(md.startsWith("2. new lab project:")).toBe(true);
    expect(md).toContain("3. First check what /context already shows.");
    expect(md).not.toContain("1. ");
  });

  it("a selection inside one code block is left to the browser", () => {
    const r = document.createRange();
    const code = textNode("const a");
    r.setStart(code, 0);
    r.setEnd(code, 5);
    expect(selectionPlainText(r, root)).toBeNull();
  });

  it("plain words inside one paragraph come back as they are", () => {
    expect(selectionPlainText(select("Ready message", 0, "Ready message"), root)).toBe("Ready message:");
  });
});

describe("B76 - text drawn with its own line breaks", () => {
  it("a bubble with white-space: pre-wrap keeps its lines", () => {
    root.innerHTML = `<div class="bubble" style="white-space: pre-wrap">first line\nsecond line</div><p>after</p>`;
    const r = document.createRange();
    r.selectNodeContents(root);
    expect(selectionPlainText(r, root)).toBe("first line\nsecond line\n\nafter");
  });
});

describe("B76 - the HTML flavour", () => {
  it("drops the collapsed text and the Copy button", async () => {
    const { visibleSelectionHtml } = await import("@/lib/selection-text");
    const r = document.createRange();
    r.selectNodeContents(root.querySelector(".msg")!);
    const html = visibleSelectionHtml(r);
    expect(html).toContain("<strong>form</strong>");
    expect(html).not.toContain("HIDDEN");
    expect(html).not.toContain(">Copy<");
  });
});

// B87 (owner report 2026-10-09 09:06): an address in bold code inside a NESTED item pasted into a
// web form as `1. - **`http://...`**`.
describe("B87 - a selection inside one block is its words only", () => {
  it("inline code in bold inside a nested item: the bare text, no ancestor markers", () => {
    root.innerHTML = `<div class="msg"><ol><li>Open the dashboard and click Create app:<ul><li>Redirect URI: <strong><code>http://127.0.0.1:8888/callback</code></strong></li><li>tick <strong>Web API</strong></li></ul></li></ol></div>`;
    expect(selectionPlainText(select("http://127.0.0.1", 0, "http://127.0.0.1"), root)).toBe("http://127.0.0.1:8888/callback");
  });

  it("part of one item with emphasis: the words, no marker, no marks", () => {
    const md = selectionPlainText(select("Remove from", 0, "the rules about"), root)!;
    expect(md).toBe("Remove from memory/rules/ui.md the rules about");
  });

  it("a heading alone: its text without the hashes", () => {
    root.innerHTML = `<div class="msg"><h2>What to do</h2><p>Step one.</p></div>`;
    expect(selectionPlainText(select("What to do", 0, "What to do"), root)).toBe("What to do");
  });

  it("a table row: the cells split by tabs", () => {
    root.innerHTML = `<div class="msg"><table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody><tr><td>alpha</td><td>12</td></tr></tbody></table></div>`;
    const r = document.createRange();
    r.selectNodeContents(root.querySelector("table")!);
    expect(selectionPlainText(r, root)).toBe("Name\tSize\nalpha\t12");
  });
});
