// E14 B612: the privacy gate fails on an analytics SDK, on the page reaching the network, and on a
// README that does not name a host Mizar contacts or the files it reads.
import { describe, it, expect } from "vitest";
import { pageOutbound, readmeProblems, sdkHits } from "../privacy-check.mjs";

const NET = `pub(crate) const OUTBOUND: &[(&str, &str)] = &[
    (
        "api.anthropic.com",
        "usage",
    ),
    ("github.com", "updates"),
];`;
const README = `# Mizar

## Privacy and security

| Host | Why | What is sent |
|---|---|---|
| \`github.com\` | updates | a download |
| \`api.anthropic.com\` | usage | the token |

**Files Mizar reads.** Mizar sends none of these files anywhere.

| Path | Why |
|---|---|

## Status
`;

describe("E14 B612: privacy you can check", () => {
  it("an analytics or crash-reporting SDK in the dependencies fails it", () => {
    const pkg = (deps) => JSON.stringify({ dependencies: deps });
    expect(sdkHits(pkg({ react: "19" }), 'name = "serde"\n')).toEqual([]);
    expect(sdkHits(pkg({ "posthog-js": "1", "@sentry/react": "8" }), "")).toHaveLength(2);
    expect(sdkHits(pkg({}), 'name = "sentry"\nname = "tauri-plugin-aptabase"\n')).toHaveLength(2);
  });

  it("the page reaching the network fails it; the app's own IPC does not", () => {
    expect(pageOutbound(['await invoke("usage")', "// fetch('https://x.example') in a comment"])).toEqual([]);
    expect(pageOutbound(['fetch("https://telemetry.example/v1")', "navigator.sendBeacon(u, b)", "new WebSocket(url)"])).toEqual([1, 2, 3]);
  });

  it("README names every host of the list and has the files table", () => {
    expect(readmeProblems(README, NET)).toEqual({ problems: [], hosts: ["api.anthropic.com", "github.com"] });
    const added = NET.replace("];", '    ("events.example.com", "new"),\n];');
    expect(readmeProblems(README, added).problems).toEqual(["README Privacy section does not name events.example.com (net_allow.rs OUTBOUND)"]);
    expect(readmeProblems(README.replace("Mizar sends none", "Mizar sends some"), NET).problems).toHaveLength(1);
  });
});
