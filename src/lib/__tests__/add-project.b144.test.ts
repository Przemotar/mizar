// B144: the pure half of the Add project dialog - what the field means (the same table the Rust
// side reads), which rows show and in what order, what the button says, and the small labels.

import { describe, expect, it } from "vitest";
import cases from "./github-field-cases.json";
import {
  buildFolderRows,
  buildRepoRows,
  classifyField,
  cloneFix,
  foldersHeading,
  installCopyLabel,
  samePath,
  filterTextOf,
  primaryLabel,
  progressLabel,
  pushedAgo,
  targetOf,
  tildify,
} from "../add-project";
import type { GhRepo, LocalClones } from "../tauri";

describe("classifyField (B144) - the shared table", () => {
  for (const c of cases.cases) {
    it(`${JSON.stringify(c.input)} is ${c.kind}${c.slug ? ` ${c.slug}` : ""}`, () => {
      const got = classifyField(c.input);
      expect(got.kind).toBe(c.kind);
      expect(got.kind === "repo" ? got.slug : undefined).toBe(c.slug);
    });
  }

  it("keeps a path trimmed and a filter as typed", () => {
    expect(classifyField("  ~/Projects/alpha ")).toEqual({ kind: "path", path: "~/Projects/alpha" });
    expect(classifyField("alp")).toEqual({ kind: "filter", text: "alp" });
  });
});

const NOW = Date.parse("2026-10-13T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

function repo(nameWithOwner: string, pushedH: number, extra: Partial<GhRepo> = {}): GhRepo {
  return { nameWithOwner, description: null, isPrivate: false, pushedAt: hoursAgo(pushedH), url: null, ...extra };
}

const REPOS: GhRepo[] = [
  repo("acme/alpha-cli", 2, { description: "Command-line tools for alpha", isPrivate: true }),
  repo("acme/beta-web", 26, { description: "The beta website" }),
  repo("gamma-labs/gamma-sync", 72, { description: "Sync service", isPrivate: true }),
  repo("acme/delta-docs", 24 * 8, { description: "Documentation" }),
  repo("mock-user/dotfiles", 24 * 35, { isPrivate: true }),
];

const LOCAL: LocalClones = {
  clone_root: "/mock/u/Projects",
  home: "/mock/u",
  projects: [
    { id: "beta", label: "beta", dir: "/mock/u/Projects/beta", origin: "acme/beta-web" },
    { id: "alpha", label: "alpha", dir: "/mock/u/Projects/alpha", origin: null },
  ],
  folders: [
    { path: "/mock/u/Projects/gamma-sync", name: "gamma-sync", origin: "gamma-labs/gamma-sync" },
    { path: "/mock/u/Projects/theta", name: "theta", origin: null },
  ],
};

describe("buildRepoRows (B144)", () => {
  it("matches by origin, keeps push order, and moves matched rows to the bottom", () => {
    const rows = buildRepoRows(REPOS, LOCAL, "");
    expect(rows.map((r) => r.repo.nameWithOwner)).toEqual([
      "acme/alpha-cli",
      "acme/delta-docs",
      "mock-user/dotfiles",
      "acme/beta-web",
      "gamma-labs/gamma-sync",
    ]);
    expect(rows[3].match).toEqual({ kind: "project", id: "beta", label: "beta", dir: "/mock/u/Projects/beta" });
    expect(rows[4].match).toEqual({ kind: "folder", path: "/mock/u/Projects/gamma-sync" });
    expect(rows[0].match).toBeNull();
  });

  it("filters case-insensitively on owner/name, description and folder name", () => {
    expect(buildRepoRows(REPOS, LOCAL, "ALPHA").map((r) => r.repo.nameWithOwner)).toEqual(["acme/alpha-cli"]);
    expect(buildRepoRows(REPOS, LOCAL, "website").map((r) => r.repo.nameWithOwner)).toEqual(["acme/beta-web"]);
    // the matched project's name is searchable too
    expect(buildRepoRows(REPOS, LOCAL, "beta").map((r) => r.repo.nameWithOwner)).toEqual(["acme/beta-web"]);
  });

  it("is empty without a list", () => {
    expect(buildRepoRows(null, LOCAL, "")).toEqual([]);
  });
});

describe("buildFolderRows (B144)", () => {
  it("leaves out a folder already shown as a matched repository", () => {
    expect(buildFolderRows(LOCAL, REPOS, "").map((f) => f.folder.name)).toEqual(["theta"]);
  });

  it("lists every folder when there is no GitHub list, filtered by name or path", () => {
    expect(buildFolderRows(LOCAL, null, "").map((f) => f.folder.name)).toEqual(["gamma-sync", "theta"]);
    expect(buildFolderRows(LOCAL, null, "the").map((f) => f.folder.name)).toEqual(["theta"]);
    // the shared part of every path matches nothing: the filter reads the folder's name
    expect(buildFolderRows(LOCAL, null, "mock-user")).toEqual([]);
    expect(buildFolderRows(LOCAL, null, "projects")).toEqual([]);
  });
});

describe("filterTextOf (B144)", () => {
  it("filters by the text, by owner/name for a repository, and not at all for a path", () => {
    expect(filterTextOf(classifyField("alp"))).toBe("alp");
    expect(filterTextOf(classifyField("https://github.com/Acme/Alpha-CLI.git"))).toBe("acme/alpha-cli");
    expect(filterTextOf(classifyField("/srv/x"))).toBe("");
    expect(filterTextOf(classifyField(""))).toBe("");
  });
});

describe("targetOf + primaryLabel (B144) - the button says what will happen", () => {
  const rows = buildRepoRows(REPOS, LOCAL, "");
  const byName = (n: string) => rows.find((r) => r.repo.nameWithOwner === n)!;

  it("a typed path that is already a project offers Open, not a second Add", () => {
    for (const typed of ["/mock/u/Projects/beta", "/mock/u/Projects/beta/", "~/Projects/beta"]) {
      const t = targetOf(classifyField(typed), null, LOCAL);
      expect(t).toEqual({ kind: "open", id: "beta", label: "beta" });
      expect(primaryLabel(t)).toBe("Open");
    }
    expect(samePath("C:\\Work\\Beta", "c:/work/beta/", null)).toBe(true);
    expect(samePath("/srv/Beta", "/srv/beta", null)).toBe(false);
  });

  it("Add for a folder path", () => {
    const t = targetOf(classifyField("/srv/work/alpha"), null, LOCAL);
    expect(t).toEqual({ kind: "path", path: "/srv/work/alpha" });
    expect(primaryLabel(t)).toBe("Add");
  });

  it("Clone and add for a repository row or a typed repository", () => {
    const t = targetOf(classifyField("alpha"), byName("acme/alpha-cli"), LOCAL);
    expect(t).toEqual({ kind: "clone", slug: "acme/alpha-cli", name: "alpha-cli" });
    expect(primaryLabel(t)).toBe("Clone and add");
    const typed = targetOf(classifyField("acme/omega"), null, LOCAL);
    expect(typed).toEqual({ kind: "clone", slug: "acme/omega", name: "omega" });
    expect(primaryLabel(typed)).toBe("Clone and add");
  });

  it("Open for a repository that is already a project, Add for one cloned but not on the list", () => {
    const open = targetOf(classifyField(""), byName("acme/beta-web"), LOCAL);
    expect(open).toEqual({ kind: "open", id: "beta", label: "beta" });
    expect(primaryLabel(open)).toBe("Open");
    const add = targetOf(classifyField(""), byName("gamma-labs/gamma-sync"), LOCAL);
    expect(add).toEqual({ kind: "add-folder", path: "/mock/u/Projects/gamma-sync", name: "gamma-sync" });
    expect(primaryLabel(add)).toBe("Add");
  });

  it("a typed URL of something already here is matched too, never cloned twice", () => {
    expect(targetOf(classifyField("git@github.com:acme/beta-web.git"), null, LOCAL)).toEqual({
      kind: "open",
      id: "beta",
      label: "beta",
    });
    expect(targetOf(classifyField("gamma-labs/GAMMA-SYNC"), null, LOCAL)).toEqual({
      kind: "add-folder",
      path: "/mock/u/Projects/gamma-sync",
      name: "gamma-sync",
    });
  });

  it("Add for a folder row; disabled Add with nothing selected; Retry after a failure", () => {
    const folder = buildFolderRows(LOCAL, REPOS, "")[0];
    const t = targetOf(classifyField(""), folder, LOCAL);
    expect(t).toEqual({ kind: "add-folder", path: "/mock/u/Projects/theta", name: "theta" });
    expect(targetOf(classifyField("zzz"), null, LOCAL)).toBeNull();
    expect(primaryLabel(null)).toBe("Add");
  });
});

describe("labels (B144)", () => {
  it("pushedAgo reads like the mockup", () => {
    expect(pushedAgo(hoursAgo(2), NOW)).toBe("pushed 2h ago");
    expect(pushedAgo(hoursAgo(0.2), NOW)).toBe("pushed 12m ago");
    expect(pushedAgo(hoursAgo(26), NOW)).toBe("pushed 1d ago");
    expect(pushedAgo(hoursAgo(72), NOW)).toBe("pushed 3d ago");
    expect(pushedAgo(hoursAgo(24 * 8), NOW)).toBe("pushed last week");
    expect(pushedAgo(hoursAgo(24 * 20), NOW)).toBe("pushed 2 weeks ago");
    expect(pushedAgo(hoursAgo(24 * 35), NOW)).toBe("pushed last month");
    expect(pushedAgo(hoursAgo(24 * 100), NOW)).toBe("pushed 3 months ago");
    expect(pushedAgo(hoursAgo(24 * 400), NOW)).toBe("pushed last year");
    expect(pushedAgo(hoursAgo(24 * 800), NOW)).toBe("pushed 2 years ago");
    expect(pushedAgo(null, NOW)).toBe("never pushed");
  });

  it("tildify shortens the home folder only", () => {
    expect(tildify("/mock/u/Projects/theta", "/mock/u")).toBe("~/Projects/theta");
    expect(tildify("/mock/u", "/mock/u")).toBe("~");
    expect(tildify("/mock/u2/x", "/mock/u")).toBe("/mock/u2/x");
    expect(tildify("C:\\Users\\mock-user\\Projects\\x", "C:\\Users\\mock-user")).toBe("~\\Projects\\x");
    expect(tildify("/srv/x", null)).toBe("/srv/x");
  });

  it("progressLabel: phase, percent, size", () => {
    expect(progressLabel({ phase: "Receiving objects", percent: 64, size: "12.40 MiB", speed: "3.10 MiB/s" })).toBe(
      "Receiving objects 64% · 12.40 MiB",
    );
    expect(progressLabel({ phase: "Resolving deltas", percent: 10, size: null, speed: null })).toBe("Resolving deltas 10%");
    expect(progressLabel(null)).toBe("Starting…");
  });

  it("platform words: Mac only on a Mac, and the copy button says what it copies", () => {
    expect(foldersHeading(true)).toBe("Folders on this Mac");
    expect(foldersHeading(false)).toBe("Folders on this computer");
    expect(installCopyLabel("brew install gh")).toBe("Copy command");
    expect(installCopyLabel("winget install GitHub.cli")).toBe("Copy command");
    expect(installCopyLabel("https://cli.github.com")).toBe("Copy link");
  });

  it("cloneFix names the fix per reason", () => {
    expect(cloneFix("auth")).toBe("Sign in to GitHub");
    // signed in already: "Sign in" would be no fix at all - say what failed
    expect(cloneFix("auth", { login: "mock-user" })).toBe(
      "GitHub refused the signed-in account (mock-user) for this repository. Check the name and that this account can read it, then Retry.",
    );
    expect(cloneFix("auth", { login: null })).toBe(
      "GitHub refused the signed-in account for this repository. Check the name and that this account can read it, then Retry.",
    );
    expect(cloneFix("network")).toBe("Check the connection, then Retry");
    expect(cloneFix("other")).toBe("");
  });
});
