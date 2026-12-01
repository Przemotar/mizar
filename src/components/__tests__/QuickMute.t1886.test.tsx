// @vitest-environment jsdom
//
// T1886 (owner s851 12:46): a one-click mute for every sound, always in the top bar, with a
// shortcut, mirroring the Settings switch (one source of truth). The test the card names: toggling
// the button silences the sound player AND flips the Settings row.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { QuickMuteButton } from "@/components/top-bar/QuickMuteButton";
import { AttentionSection } from "@/components/settings/sections";
import { attentionSound, soundsMuted } from "@/lib/sound-feedback";
import { DEFAULT_ATTENTION_SETTINGS, loadAttentionSettings, toggleSoundsMuted } from "@/lib/attention";
import { SHORTCUTS } from "@/commands/registry";

/** A Web Audio stand-in that counts the voices it is asked to start. */
let started = 0;
function fakeNode(): unknown {
  const param = { value: 0, setValueAtTime: () => {}, setValueCurveAtTime: () => {} };
  return new Proxy(
    {},
    {
      get: (_t, p) => {
        if (p === "connect") return () => {};
        if (p === "start") return () => { started += 1; };
        if (p === "stop") return () => {};
        if (p === "buffer") return null;
        return param;
      },
      set: () => true,
    },
  );
}
class FakeAudioContext {
  state = "running";
  currentTime = 0;
  sampleRate = 8000;
  destination = fakeNode();
  resume() { return Promise.resolve(); }
  createBuffer(_c: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
  createOscillator() { return fakeNode(); }
  createGain() { return fakeNode(); }
  createBiquadFilter() { return fakeNode(); }
  createBufferSource() { return fakeNode(); }
  createDynamicsCompressor() { return fakeNode(); }
  createConvolver() { return fakeNode(); }
}

beforeEach(() => {
  window.localStorage.clear();
  started = 0;
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
});
afterEach(cleanup);

describe("T1886 quick mute", () => {
  it("the button silences the player and flips the Settings row; again, and both come back", () => {
    render(
      <>
        <QuickMuteButton />
        <AttentionSection />
      </>,
    );
    const button = screen.getByTestId("top-bar-mute");
    const row = screen.getByTestId("settings-mute-sounds").querySelector('[role="switch"]')!;
    expect(button.getAttribute("title")).toMatch(/^Mute sounds/);
    expect(row.getAttribute("aria-checked")).toBe("false");

    // Unmuted: a sound really plays (the fake counts started voices).
    attentionSound.preview("turn_done");
    expect(started).toBeGreaterThan(0);

    fireEvent.click(button);
    expect(soundsMuted()).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("title")).toMatch(/^Unmute sounds/);
    expect(row.getAttribute("aria-checked")).toBe("true");
    started = 0;
    attentionSound.preview("turn_done");
    attentionSound.play("error");
    expect(started).toBe(0);

    fireEvent.click(button);
    expect(soundsMuted()).toBe(false);
    expect(row.getAttribute("aria-checked")).toBe("false");
  });

  it("the Settings row drives the button (one flag, either side)", () => {
    render(
      <>
        <QuickMuteButton />
        <AttentionSection />
      </>,
    );
    fireEvent.click(screen.getByTestId("settings-mute-sounds").querySelector('[role="switch"]')!);
    expect(screen.getByTestId("top-bar-mute").getAttribute("data-muted")).toBe("true");
  });

  it("muted is neutral, never the attention amber", () => {
    render(<QuickMuteButton />);
    act(() => {
      toggleSoundsMuted();
    });
    const button = screen.getByTestId("top-bar-mute");
    expect(button.getAttribute("data-muted")).toBe("true");
    expect(button.style.color).toBe("");
    expect(button.className).toBe("lc-icon-btn");
  });

  it("persists per install and keeps the rest of the attention settings", () => {
    toggleSoundsMuted();
    expect(loadAttentionSettings()).toEqual({ ...DEFAULT_ATTENTION_SETTINGS, soundPolicy: "always", desktop: true, muted: true, toastWords: true });
  });

  it("Ctrl+Alt+M is listed in the shortcuts overlay", () => {
    const entry = SHORTCUTS.find((s) => s.id === "nav.mute-sounds");
    expect(entry?.combo).toEqual(["Ctrl", "Alt", "M"]);
  });
});
