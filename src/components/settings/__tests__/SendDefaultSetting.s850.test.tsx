// @vitest-environment jsdom
//
// Owner s850: "Enter while a turn is running" is a per-agent choice in Settings, stored where the
// composer reads it (`readSendDefault`), default Send now.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emptyProjectRoot: () => Promise.resolve("/mock/u/claude-projects"),
  projectsRootGet: () => Promise.resolve({ path: null, setting_file: null }),
}));

import { NewSessionsSection } from "../sections";
import { useAgentsStore } from "@/stores/agentsStore";
import { readSendDefault, sendDefaultKey } from "@/lib/send-mode";

beforeEach(() => {
  window.localStorage.removeItem(sendDefaultKey("alpha"));
  window.localStorage.removeItem(sendDefaultKey("beta"));
  useAgentsStore.setState({
    agents: [
      { id: "alpha", label: "Alpha", working_dir: "/a" },
      { id: "beta", label: "Beta", working_dir: "/b" },
    ],
  } as never);
});
afterEach(cleanup);

const choice = (agent: string, label: string) =>
  within(screen.getByTestId(`send-default-${agent}`)).getByRole("radio", { name: label });

describe("send-default setting", () => {
  it("shows Send now selected by default for every agent", () => {
    render(<NewSessionsSection />);
    expect(choice("alpha", "Claude Code queue").getAttribute("aria-checked")).toBe("true");
    expect(choice("beta", "After this turn").getAttribute("aria-checked")).toBe("false");
  });

  it("writes the choice per agent where the composer reads it", () => {
    render(<NewSessionsSection />);
    fireEvent.click(choice("alpha", "After this turn"));
    expect(readSendDefault("alpha")).toBe("queue");
    expect(readSendDefault("beta")).toBe("send-now");
    expect(choice("alpha", "After this turn").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(choice("alpha", "Claude Code queue"));
    expect(readSendDefault("alpha")).toBe("send-now");
  });

  // T1875 (owner s851): the override key is Alt+Enter; Shift+Enter is a new line.
  it("names Alt+Enter as the other one and Shift+Enter as a new line", () => {
    render(<NewSessionsSection />);
    // B236 (F10): the keys are key chips in the platform's notation (jsdom is not a Mac: Alt+Enter)
    const hint = [...document.querySelectorAll(".lc-set-hint")].find((h) => /Alt\+Enter/.test(h.textContent ?? ""))!;
    const chips = [...hint.querySelectorAll("kbd")].map((k) => k.textContent);
    expect(chips).toEqual(["Alt+Enter", "Shift+Enter"]);
    expect(hint.textContent).toMatch(/Alt\+Enter always does the other one; Shift\+Enter is a new line/);
  });

  it("reads a stored choice back", () => {
    window.localStorage.setItem(sendDefaultKey("beta"), "queue");
    render(<NewSessionsSection />);
    expect(choice("beta", "After this turn").getAttribute("aria-checked")).toBe("true");
  });
});
