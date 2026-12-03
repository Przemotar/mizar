// B651 (the maintainer 25.11: what is "work"?): a session is named by the agent that owns the
// work. FAILS BEFORE: the card and the Inbox named a session by its folder's last segment ("work",
// "fix-1"), and a test copy whose folder ends with a project's name was taken for that project.
import { describe, it, expect } from "vitest";
import { isTempCopy, workOwner } from "./work-owner";
import { withTabNames } from "./spend-rate-driver";
import { agentGroups, cardRows, drawRate, rateDriver } from "./spend-rate-view";
import { mergeOrigins, ORIGINS_MAX } from "@/stores/detachedSessionsStore";
import type { SpendSnapshot } from "@/stores/spendRateStore";
import type { MachineSession } from "@/lib/tauri";

const AGENTS = [
  { id: "alpha", label: "alpha", working_dir: "D:/dev/projects/alpha" },
  { id: "beta", label: "beta", working_dir: "D:/dev/projects/beta" },
];

describe("B651 workOwner", () => {
  it("a project's worktree belongs to the project", () => {
    expect(
      workOwner(AGENTS, {
        cwd: "D:\\dev\\projects\\beta\\.claude\\worktrees\\fix-1",
      }),
    ).toEqual({ agentId: "beta", name: "beta", kind: "conversation" });
    expect(
      workOwner(AGENTS, { cwd: "D:/dev/projects/beta", run: true })?.kind,
    ).toBe("run");
  });

  it("a temp copy is a test even when its folder ends with a project's name", () => {
    const cwd =
      "D:\\dev\\AppData\\Local\\Temp\\cc\\ab12\\projects\\alpha";
    expect(isTempCopy(cwd)).toBe(true);
    expect(workOwner(AGENTS, { cwd })).toEqual({
      agentId: null,
      name: "test · alpha",
      kind: "test",
    });
    expect(
      workOwner(AGENTS, { cwd, spawnedByCwd: "D:/dev/projects/beta" }),
    ).toEqual({ agentId: "beta", name: "test · beta", kind: "test" });
    expect(isTempCopy("/private/var/folders/x1/T/cc/alpha")).toBe(true);
    expect(isTempCopy("/tmp/bench/work")).toBe(true);
    expect(isTempCopy("D:/dev/projects/alpha")).toBe(false);
  });

  it("a session another session started in a folder no project holds is that agent's test", () => {
    expect(
      workOwner(AGENTS, {
        cwd: "D:/dev/.wt/bw-9f/work",
        spawnedByCwd: "D:/dev/projects/alpha",
      }),
    ).toEqual({ agentId: "alpha", name: "test · alpha", kind: "test" });
    // the starter is no project either: its folder names it
    expect(
      workOwner(AGENTS, {
        cwd: "D:/dev/.wt/bw-9f/work",
        spawnedByCwd: "D:/elsewhere/bench",
      })?.name,
    ).toBe("test · bench");
  });

  it("a project's own session is its own, whoever started it", () => {
    expect(
      workOwner(AGENTS, {
        cwd: "D:/dev/projects/beta",
        spawnedByCwd: "D:/dev/projects/alpha",
        run: true,
      }),
    ).toEqual({ agentId: "beta", name: "beta", kind: "run" });
  });

  it("a folder nobody owns and nobody started gives nothing better than its name", () => {
    expect(workOwner(AGENTS, { cwd: "D:/scratch/delta" })).toBeNull();
    expect(workOwner(AGENTS, { cwd: null })).toBeNull();
  });
});

const snap = (
  top: SpendSnapshot["top"],
  multiple = 1.2,
  ratePerH = 100,
): SpendSnapshot => ({
  ratePerH,
  spark: new Array(30).fill(ratePerH),
  usual: { usdPerHour: ratePerH / multiple, basis: "hour-of-day", n: 5 },
  multiple,
  alertMultiple: multiple,
  tone: "muted",
  top,
});

describe("B651 the spend card", () => {
  const ownerOf = (_uuid: string, cwd: string | undefined) =>
    workOwner(AGENTS, {
      cwd,
      spawnedByCwd: cwd?.includes("/.wt/")
        ? "D:/dev/projects/alpha"
        : null,
    });
  const raw = snap(
    [
      {
        sessionUuid: "pane-a",
        usd: 4,
        share: 0.4,
        name: null,
        model: "Opus 5.5",
      },
      {
        sessionUuid: "bench",
        usd: 3,
        share: 0.3,
        name: null,
        model: "Opus 5.5",
        project: "work",
        cwd: "D:/dev/.wt/bw-9f/work",
      },
      {
        sessionUuid: "wt",
        usd: 2,
        share: 0.2,
        name: null,
        model: "Opus 5.5",
        project: "fix-1",
        cwd: "D:/dev/projects/beta/.claude/worktrees/fix-1",
      },
      {
        sessionUuid: "other",
        usd: 1,
        share: 0.1,
        name: null,
        model: "Haiku 5.5",
        project: "delta",
        cwd: "D:/scratch/delta",
      },
    ],
    2.5,
  );
  const joined = withTabNames(
    raw,
    { "pane-a": "alpha · main" },
    { "pane-a": { id: "alpha", name: "alpha" } },
    ownerOf,
  );

  it("names each row by its owner: a test is its own row, never folded into the runner's conversation", () => {
    const g = agentGroups(joined);
    expect(g.map((x) => x.name)).toEqual([
      "alpha",
      "test · alpha",
      "beta",
      "delta",
    ]);
    expect(g.find((x) => x.name === "test · alpha")?.kinds).toEqual(["test"]);
    expect(g.find((x) => x.name === "beta")?.agentId).toBe("beta");
  });

  it("each row says what it is; the test row is not 'outside', the unknown folder still is", () => {
    const rows = cardRows(joined);
    expect(rows.map((r) => `${r.name} · ${r.meta}`)).toEqual([
      'alpha · "alpha · main" · Opus 5.5',
      'test · alpha · "work" · Opus 5.5',
      'beta · outside · "fix-1" · Opus 5.5',
      "delta · outside · Haiku 5.5",
    ]);
    expect(rows[1].dot).toBe("outside");
    expect(rows[2].dot).toBe("agent");
  });

  it("at twice the usual pace or more the card names the row that drives it; below, nothing", () => {
    expect(rateDriver(joined)).toBe("alpha $40.0/h of $100/h");
    expect(drawRate({ snap: joined, known: true }).driver).toBe(
      "alpha $40.0/h of $100/h",
    );
    expect(rateDriver({ ...joined, multiple: 1.9 })).toBeNull();
    expect(drawRate({ snap: joined, known: false }).driver).toBeNull();
  });

  it("a run nobody types into says so", () => {
    const s = withTabNames(
      snap([
        {
          sessionUuid: "bg",
          usd: 1,
          share: 1,
          name: null,
          model: null,
          project: "beta",
          cwd: "D:/dev/projects/beta",
        },
      ]),
      {},
      {},
      (_u, cwd) => workOwner(AGENTS, { cwd, run: true }),
    );
    expect(cardRows(s)[0]).toMatchObject({
      name: "beta",
      meta: "outside · run",
    });
  });
});

describe("B651 mergeOrigins", () => {
  const m = (
    uuid: string,
    extra: Partial<MachineSession> = {},
  ): MachineSession => ({
    session_uuid: uuid,
    pid: 1,
    cwd: `C:/w/${uuid}`,
    status: "busy",
    name: uuid,
    kind: "interactive",
    entrypoint: "cli",
    started_at: 0,
    title: null,
    ...extra,
  });

  it("keeps who started a session after it ends, and what it was", () => {
    const a = mergeOrigins(
      {},
      [],
      [
        m("s1", { spawned_by_cwd: "D:/dev/projects/alpha" }),
        m("s2", { kind: "bg" }),
        m("s3", { entrypoint: "sdk-cli" }),
      ],
    );
    expect(a.s1).toEqual({
      cwd: "C:/w/s1",
      spawnedByCwd: "D:/dev/projects/alpha",
      run: false,
    });
    expect(a.s2.run).toBe(true);
    expect(a.s3.run).toBe(true);
    const b = mergeOrigins(a, [], []);
    expect(b).toBe(a);
  });

  it("holds the newest ORIGINS_MAX", () => {
    const many = Array.from({ length: ORIGINS_MAX + 5 }, (_, i) => m(`s${i}`));
    const o = mergeOrigins({}, [], many);
    expect(Object.keys(o)).toHaveLength(ORIGINS_MAX);
    expect(o.s0).toBeUndefined();
    expect(o[`s${ORIGINS_MAX + 4}`]).toBeDefined();
  });
});
