// @vitest-environment jsdom
//
// Audit L4 (s850): every Settings section says where its setting lives; "Reports" was the one
// without a scope chip. FAILS BEFORE: no "this app" badge next to the Reports title.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<typeof import("@/lib/tauri")>()),
  reportDir: () => Promise.resolve({ dir: "/src/launcher/reports", in_checkout: true }),
}));

import { ReportsSection } from "../sections";

afterEach(cleanup);

describe("L4: Reports carries its scope chip", () => {
  it("renders THIS APP next to the Reports title", () => {
    render(<ReportsSection />);
    const title = screen.getByRole("heading", { name: "Reports" });
    expect(title.parentElement?.textContent).toContain("this app");
  });
});
