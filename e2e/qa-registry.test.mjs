// B716: qa-run's registry put-aside never writes JSON, reads the old JSON side file, and a
// JSON-encoded registry is recognised.
import { describe, expect, it } from "vitest";
import { asideFor, isJsonEncodedRegistry, previousRegistry } from "./qa-registry.mjs";

const P = { registry: "r.yaml", side: "r.yaml.qa-run-was", none: "r.yaml.qa-run-was-none" };
const fsOf = (files) => ({ exists: (p) => p in files, read: (p) => files[p] });
const YAML = "agents:\n  - id: accept\n";

describe("B716: the audit registry around a qa-run", () => {
  it("recognises the JSON-encoded registry that was found, and not a YAML one", () => {
    expect(isJsonEncodedRegistry(JSON.stringify(YAML))).toBe(true);
    expect(isJsonEncodedRegistry(YAML)).toBe(false);
    expect(isJsonEncodedRegistry('"half')).toBe(false);
  });
  it("puts aside the YAML itself, or a marker when there was none", () => {
    expect(asideFor(YAML, P)).toEqual([P.side, YAML]);
    expect(asideFor(false, P)).toEqual([P.none, ""]);
  });
  it("reads what was put aside: YAML, the old JSON form, the marker, or the live registry", () => {
    expect(previousRegistry(P, fsOf({ [P.side]: YAML }))).toBe(YAML);
    expect(previousRegistry(P, fsOf({ [P.side]: JSON.stringify(YAML) }))).toBe(YAML);
    expect(previousRegistry(P, fsOf({ [P.none]: "", [P.registry]: "cases" }))).toBe(false);
    expect(previousRegistry(P, fsOf({ [P.registry]: YAML }))).toBe(YAML);
    expect(previousRegistry(P, fsOf({}))).toBe(false);
  });
});
