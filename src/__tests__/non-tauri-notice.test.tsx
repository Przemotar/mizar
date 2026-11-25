// @vitest-environment jsdom
// s703: the web build outside the Tauri runtime must render the honest notice, not an auth-error
// cascade (frontend-gate caught the TypeError card; this pins the replacement).
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { NonTauriNotice } from "../components/app/NonTauriNotice";

describe("NonTauriNotice", () => {
  it("names the desktop runtime and the way to start it", () => {
    render(<NonTauriNotice />);
    expect(screen.getByText(/needs its desktop runtime/i)).toBeTruthy();
    expect(screen.getByText(/pnpm tauri dev/i)).toBeTruthy();
  });
});
