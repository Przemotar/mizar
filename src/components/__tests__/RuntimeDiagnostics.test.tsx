// @vitest-environment jsdom
//
// Component test for the Runtime Diagnostics overlay (session 234, Hermes Slice 5).
// Mocks the Tauri get_runtime_diagnostics bridge to verify the overlay renders
// binary status, version, platform + config paths — de-risks the runtime-pending
// overlay at render level.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { RuntimeDiagnostics } from "../diagnostics/RuntimeDiagnostics";
import { getRuntimeDiagnostics } from "@/lib/tauri";

vi.mock("@/lib/tauri", () => ({
  getRuntimeDiagnostics: vi.fn(),
}));
vi.mock("@/lib/copy-to-clipboard", () => ({
  copyToClipboard: vi.fn().mockResolvedValue(true),
}));

const mockDiag = vi.mocked(getRuntimeDiagnostics);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SAMPLE = {
  launcher_version: "0.1.0",
  platform: "windows / x86_64",
  claude_binary_found: true,
  claude_binary: "C:/bin/claude.exe",
  cwd: "C:/repo",
  agent_config_paths: [
    { path: "C:/repo/agents-config.yaml", exists: true },
    { path: "C:/other/agents-config.yaml", exists: false },
  ],
  agent_count: 3,
};

describe("RuntimeDiagnostics", () => {
  it("renders nothing when closed", () => {
    const { container } = render(<RuntimeDiagnostics open={false} onClose={() => {}} />);
    expect(container.firstChild).toBeNull();
    expect(mockDiag).not.toHaveBeenCalled();
  });

  it("renders binary status, version, platform and config paths on open", async () => {
    mockDiag.mockResolvedValue(SAMPLE);
    render(<RuntimeDiagnostics open onClose={() => {}} />);
    expect(await screen.findByText("found ✓")).toBeTruthy();
    expect(screen.getByText("0.1.0")).toBeTruthy();
    expect(screen.getByText("windows / x86_64")).toBeTruthy();
    expect(screen.getByText("C:/repo/agents-config.yaml")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy(); // agent count
  });

  it("flags a missing claude binary", async () => {
    mockDiag.mockResolvedValue({ ...SAMPLE, claude_binary_found: false, claude_binary: "claude not in PATH" });
    render(<RuntimeDiagnostics open onClose={() => {}} />);
    expect(await screen.findByText("NOT found ✗")).toBeTruthy();
  });

  it("surfaces an error when the bridge rejects", async () => {
    mockDiag.mockRejectedValue("no app handle");
    render(<RuntimeDiagnostics open onClose={() => {}} />);
    expect(await screen.findByText(/Failed to fetch diagnostics/)).toBeTruthy();
  });
});
