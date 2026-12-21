// B898 (the live pass, 2026-12-21): on the light theme the working sweep was mixed from the text colour,
// near black, and read as a grey smear across the sidebar's rows; on the dark theme the same mix is a soft
// glow. Every sweep takes its ink from --sweep-ink, lighter on light paper. FAILS BEFORE.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = (f: string) => readFileSync(join(process.cwd(), "src", f), "utf8");

it("every sweep's band takes the sweep ink, and the light theme's is a part of the text colour", () => {
  const shell = css("shell.css");
  expect(shell).not.toMatch(/color-mix\(in srgb, var\(--fg-primary\) [^,]+, transparent\) 50%/);
  expect((shell.match(/var\(--sweep-ink\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
  const inks = [...css("theme/tokens.css").matchAll(/--sweep-ink: ([^;]+);/g)].map((m) => m[1]);
  expect(inks).toEqual(["var(--fg-primary)", "color-mix(in srgb, var(--fg-primary) 40%, transparent)"]);
});
