// @vitest-environment jsdom
// L004 finding 7 (owner 2026-09-28): one Chip, three variants.
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Chip } from "../ui/Chip";

afterEach(cleanup);

describe("L004 Chip", () => {
  it("neutral / status / attention map onto the one .lc-tag shape", () => {
    const { container } = render(
      <>
        <Chip caps>this app</Chip>
        <Chip variant="status" dot="working" active>2 running</Chip>
        <Chip variant="attention">needs you</Chip>
      </>,
    );
    const [n, s, a] = [...container.querySelectorAll(".lc-tag")];
    expect(n!.className).toBe("lc-tag is-caps");
    expect(s!.className).toBe("lc-tag lc-tag--status is-active");
    expect(s!.querySelector(".lc-dot.lc-dot--working")).not.toBeNull();
    expect(a!.className).toBe("lc-tag lc-tag--attention");
  });
});
