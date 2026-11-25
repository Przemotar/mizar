// @vitest-environment jsdom
// B493 (19) + review: a resumed pane's unconfirmed model guess is the model its transcript last ran
// on - but only while the tab still runs THAT resume. The seed store keeps a tab's entry; a fresh
// start after it (no resume uuid, or another one) is another session and must not show it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ClaudeBanner } from "../stream-view/ClaudeBanner";
import { useResumeCtxStore } from "@/stores/resumeCtxStore";

const TAB = "tab-b493-banner";
const banner = (resumeUuid: string | undefined) =>
  render(
    <ClaudeBanner info={null} fallbackCwd="/mock/alpha" agentId="alpha" effort="auto" claudeMdSize={null} ccModel="claude-haiku-5-5" sessionId="sess-b493" tabId={TAB} resumeUuid={resumeUuid} />,
  );

describe("B493 banner model guess on a resumed pane", () => {
  beforeEach(() => useResumeCtxStore.getState().seed(TAB, "uuid-old", 1000, null, "claude-opus-5-5"));
  afterEach(cleanup);

  it("names the transcript's model while the tab runs that resume", () => {
    banner("uuid-old");
    expect(screen.getByTestId("banner-model").textContent).toMatch(/Opus/);
  });
  it("a fresh start after it does not inherit the old resume's model", () => {
    banner(undefined);
    expect(screen.getByTestId("banner-model").textContent).toMatch(/Haiku/);
  });
  it("nor does another resume", () => {
    banner("uuid-other");
    expect(screen.getByTestId("banner-model").textContent).not.toMatch(/Opus/);
  });
});
