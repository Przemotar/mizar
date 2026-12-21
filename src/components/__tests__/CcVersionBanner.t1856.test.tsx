// @vitest-environment jsdom
//
// T1856 row 4: the TUI parser (question and permission cards) was tested on one Claude Code
// version, the manifest's. At startup the installed `claude --version` is compared with it; a
// difference is SAID, in a dismissable banner, dismissed per version. An unknown installed version
// is said as unknown, never assumed equal.

import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { ccVersionNotice, CcVersionBanner } from "../app/CcVersionBanner";
import { installLiveModelCatalog, CC_MANIFEST_VERSION } from "@/generated/cc-capabilities";

beforeEach(() => {
  window.localStorage.clear();
  installLiveModelCatalog(null);
});
afterEach(cleanup);

describe("ccVersionNotice (verdict)", () => {
  it("says nothing before the installed version was read", () => {
    expect(ccVersionNotice(null, "2.1.280", null)).toBeNull();
  });

  it("says nothing when the installed version equals the tested one", () => {
    expect(ccVersionNotice({ ccVersion: "2.1.280", error: null }, "2.1.280", null)).toBeNull();
  });

  it("a few releases newer, as everybody's is most of the time: nothing; from about a month on, or another minor, the row", () => {
    const at = (ccVersion: string) => ccVersionNotice({ ccVersion, error: null }, "2.1.280", null)?.key ?? null;
    expect([at("2.1.281"), at("2.1.294"), at("2.1.295"), at("2.2.0"), at("3.0.0")]).toEqual([null, null, "2.1.295", "2.2.0", "3.0.0"]);
  });

  it("names both versions when they are far apart", () => {
    const n = ccVersionNotice({ ccVersion: "2.1.300", error: null }, "2.1.280", null);
    expect(n?.key).toBe("2.1.300");
    expect(n?.text).toBe(
      "Tested with Claude Code 2.1.280; you have 2.1.300. A newer Claude Code may show some screens only in the terminal view.",
    );
  });

  it("B425: an older installed version gets the plain fallback line", () => {
    const n = ccVersionNotice({ ccVersion: "2.1.270", error: null }, "2.1.280", null);
    expect(n?.text).toBe("Tested with Claude Code 2.1.280; you have 2.1.270. Some screens may show only in the terminal view.");
  });

  it("says unknown when the installed version could not be read, never equal", () => {
    const n = ccVersionNotice({ ccVersion: null, error: "claude not found" }, "2.1.280", null);
    expect(n?.key).toBe("unknown");
    expect(n?.text).toContain("Tested with Claude Code 2.1.280; your version is unknown");
    expect(n?.text).toContain("Some screens may show only in the terminal view.");
  });

  it("a dismissal holds for that version only", () => {
    expect(ccVersionNotice({ ccVersion: "2.1.300", error: null }, "2.1.280", "2.1.300")).toBeNull();
    expect(ccVersionNotice({ ccVersion: "2.1.301", error: null }, "2.1.280", "2.1.300")?.key).toBe("2.1.301");
  });
});

describe("CcVersionBanner", () => {
  it("shows the banner once the live read lands with another version, and Dismiss remembers it", () => {
    const { queryByTestId, getByText } = render(<CcVersionBanner />);
    expect(queryByTestId("cc-version-banner")).toBeNull();
    act(() => installLiveModelCatalog({ ccVersion: "9.9.9", catalog: null, error: null }));
    expect(queryByTestId("cc-version-banner")?.textContent).toContain(
      `Tested with Claude Code ${CC_MANIFEST_VERSION}; you have 9.9.9.`,
    );
    fireEvent.click(getByText("Dismiss"));
    expect(queryByTestId("cc-version-banner")).toBeNull();
    cleanup();
    const again = render(<CcVersionBanner />);
    expect(again.queryByTestId("cc-version-banner")).toBeNull();
  });
});
