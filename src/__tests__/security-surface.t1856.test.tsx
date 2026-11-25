// @vitest-environment jsdom
//
// T1856 row 5 (s850): hardening before a public repo.
//   * a Content-Security-Policy instead of `csp: null` (no inline or eval'd script, no plugins,
//     network only to the app itself and Tauri's IPC);
//   * no fs / shell permissions: the frontend imports neither plugin (every file read and every
//     process start goes through the Rust commands), so `$HOME/**` read access and `shell:default`
//     were attack surface with no user;
//   * assistant markdown cannot run script: raw HTML is not rendered, `javascript:` links are
//     neutralised, event-handler attributes never reach the DOM.

import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { render, cleanup, waitFor } from "@testing-library/react";
import { Markdown } from "@/components/claude/Markdown";

const ROOT = join(__dirname, "..", "..");
const conf = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")) as {
  app: { security: { csp: string | null } };
};

function directives(csp: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name, values);
  }
  return out;
}

afterEach(cleanup);

describe("Content-Security-Policy", () => {
  it("is set, and allows no inline or eval'd script", () => {
    const csp = conf.app.security.csp;
    expect(typeof csp).toBe("string");
    const d = directives(csp!);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("script-src")).toEqual(["'self'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
    // Tauri's IPC is the only network the frontend needs (both forms: custom protocol + localhost).
    expect(d.get("connect-src")).toEqual(expect.arrayContaining(["'self'", "ipc:", "http://ipc.localhost"]));
    expect(csp).not.toMatch(/unsafe-eval/);
  });
});

describe("capabilities", () => {
  const perms = readdirSync(join(ROOT, "src-tauri", "capabilities"))
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      const cap = JSON.parse(readFileSync(join(ROOT, "src-tauri", "capabilities", f), "utf8")) as {
        permissions: Array<string | { identifier: string }>;
      };
      return cap.permissions.map((p) => (typeof p === "string" ? p : p.identifier));
    });

  it("grant no filesystem and no shell access to the webview", () => {
    expect(perms.filter((p) => p.startsWith("fs:"))).toEqual([]);
    expect(perms.filter((p) => p.startsWith("shell:"))).toEqual([]);
  });
});

describe("markdown injection", () => {
  it("assistant markdown cannot run script", async () => {
    const w = window as unknown as { __pwned?: number };
    delete w.__pwned;
    const md = [
      "<script>window.__pwned = 1</script>",
      '<img src="x" onerror="window.__pwned = 2">',
      "[click](javascript:window.__pwned=3)",
      '<a href="javascript:window.__pwned=4">raw link</a>',
      "![img](javascript:window.__pwned=5)",
      "text after",
    ].join("\n\n");
    const { container, findByText } = render(<Markdown>{md}</Markdown>);
    await findByText(/text after/);
    await waitFor(() => expect(container.querySelector("script")).toBeNull());
    for (const el of Array.from(container.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.startsWith("on"), `${el.tagName} carries ${attr.name}`).toBe(false);
        expect(attr.value.trim().toLowerCase().startsWith("javascript:"), `${el.tagName} ${attr.name}`).toBe(false);
      }
    }
    expect(w.__pwned).toBeUndefined();
  });

  // METR 2026-10-06: a math block in an agent's text ran script in a transcript
  // viewer (MathJax \href). KaTeX here runs with `trust: false`, so a javascript: link stays text.
  it("a math block cannot carry a script link", async () => {
    const md = ["$$\\href{javascript:window.__pwned=6}{x}$$", "", "$\\url{javascript:window.__pwned=7}$", "", "math after"].join("\n");
    const { container, findByText } = render(<Markdown>{md}</Markdown>);
    await findByText(/math after/);
    await waitFor(() => expect(container.querySelector(".katex, .katex-error")).not.toBeNull());
    for (const el of Array.from(container.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.startsWith("on"), `${el.tagName} carries ${attr.name}`).toBe(false);
        expect(attr.value.trim().toLowerCase().includes("javascript:") && attr.name === "href", `${el.tagName} ${attr.name}`).toBe(false);
      }
    }
    expect(container.querySelector("a[href^='javascript']")).toBeNull();
  });
});
