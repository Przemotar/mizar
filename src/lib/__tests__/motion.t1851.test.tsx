// @vitest-environment jsdom
//
// T1851 card A (s850): the motion foundation. The CSS rule that zeroes animations under reduced
// motion does not reach element.animate(), so the JS side has one gate, motionEnabled(); these
// tests pin both of its inputs, the Settings switch that feeds one of them, and the CSS cleanup
// (tokens mirrored in JS, no transition-all, the rule-26 pulses gone).

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  EASE_OUT,
  MOTION_FAST_MS,
  MOTION_MOVE_MS,
  applyMotionPref,
  getMotionPref,
  initMotionPref,
  motionEnabled,
} from "../motion";

// outside Tauri there is no event bus: the broadcast and its listener fail quietly
vi.mock("@/lib/tauri", () => ({
  emitEvent: () => Promise.reject(new Error("no event bus")),
  listenEvent: () => Object.assign(() => {}, { ready: Promise.resolve(false) }),
}));

import { InterfaceSection } from "@/components/settings/sections";

const SRC = join(__dirname, "..", "..");
const css = (f: string) => readFileSync(join(SRC, f), "utf8");

function setReducedMotion(on: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: on && q.includes("prefers-reduced-motion"),
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-motion");
  setReducedMotion(false);
});
afterEach(cleanup);

describe("motionEnabled: one gate for every JS animation", () => {
  it("Subtle and no OS preference: motion on", () => {
    applyMotionPref("subtle", false);
    expect(motionEnabled()).toBe(true);
  });
  it("the setting Off: no motion", () => {
    applyMotionPref("off", false);
    expect(motionEnabled()).toBe(false);
  });
  it("OS reduced motion wins over Subtle", () => {
    applyMotionPref("subtle", false);
    setReducedMotion(true);
    expect(motionEnabled()).toBe(false);
  });
});

describe("the stored setting", () => {
  it("defaults to Subtle, and garbage in storage reads as Subtle", () => {
    expect(getMotionPref()).toBe("subtle");
    localStorage.setItem("cl-motion-v1", "wobbly");
    expect(getMotionPref()).toBe("subtle");
  });
  it("a committed choice persists and sets data-motion on <html>", () => {
    applyMotionPref("off");
    expect(localStorage.getItem("cl-motion-v1")).toBe("off");
    expect(document.documentElement.getAttribute("data-motion")).toBe("off");
  });
  it("a window applies the stored choice at boot and follows another window's change", () => {
    localStorage.setItem("cl-motion-v1", "off");
    const stop = initMotionPref();
    expect(document.documentElement.getAttribute("data-motion")).toBe("off");
    window.dispatchEvent(new StorageEvent("storage", { key: "cl-motion-v1", newValue: "subtle" }));
    expect(document.documentElement.getAttribute("data-motion")).toBe("subtle");
    stop();
  });
});

describe("Settings > Interface: Motion Subtle / Off", () => {
  it("shows Subtle selected by default; choosing Off turns motion off and stores it", () => {
    render(<InterfaceSection />);
    const group = screen.getByTestId("motion-choice");
    const subtle = within(group).getByRole("radio", { name: /subtle/i });
    const off = within(group).getByRole("radio", { name: /^off/i });
    expect(subtle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(off);
    expect(off.getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem("cl-motion-v1")).toBe("off");
    expect(motionEnabled()).toBe(false);
  });
});

describe("the CSS half", () => {
  const styles = css("styles.css");
  const shell = css("shell.css");

  it("the JS constants mirror the tokens", () => {
    expect(styles).toContain(`--motion-fast: ${MOTION_FAST_MS}ms;`);
    expect(styles).toContain(`--motion-move: ${MOTION_MOVE_MS}ms;`);
    expect(styles).toContain(`--ease-out: ${EASE_OUT};`);
    expect(styles).not.toContain("--duration-slow");
  });

  it("Motion Off joins the reduced-motion blanket rule", () => {
    expect(styles).toMatch(/html\[data-motion="off"\] \*,[\s\S]{0,300}transition-duration: 0\.01ms !important;/);
  });

  it("attention is steady (rule 26): no glow loop on a waiting pane, no pulse on the chip dot", () => {
    expect(styles).not.toContain("lc-attn-glow");
    const dot = styles.slice(styles.indexOf(".lc-attention-dot {"));
    expect(dot.slice(0, dot.indexOf("}"))).not.toContain("animation");
  });

  it("dead motion CSS is gone", () => {
    for (const dead of ["am-fade-in", ".am-stagger", "lc-busy-pulse", "lc-ping-fade", "lc-pane-header-row2"]) {
      expect(styles + shell).not.toContain(dead);
    }
  });

  it("no transition-all anywhere in src, and the switch knob moves by transform", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) return n === "__tests__" ? [] : walk(p);
        return /\.(tsx?|css)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
      });
    const hits = walk(SRC).filter((f) => readFileSync(f, "utf8").includes("transition-all"));
    expect(hits).toEqual([]);
    const knob = shell.slice(shell.indexOf(".lc-switch::after {"));
    expect(knob.slice(0, knob.indexOf("}"))).toContain("transition: transform");
  });
});
