// Type declarations for modules the tests import by a path TypeScript cannot type on its own
// (B277: the tests are typechecked, `tsconfig.tests.json`). Test-only: `tsconfig.json` never sees it.

// DiffWordLevel.s845 reaches the diff viewer's engine by path (the package exports only its root),
// the ESM build the bundled component runs. The package ships declarations for the same module
// beside its CJS build; this points the ESM path at them.
declare module "*/react-diff-viewer-continued/lib/esm/src/compute-lines.js" {
  export const computeLineInformation: typeof import("../../node_modules/react-diff-viewer-continued/lib/cjs/src/compute-lines").computeLineInformation;
}
