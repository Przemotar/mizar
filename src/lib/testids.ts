// Test ids the app and its out-of-process probes BOTH depend on.
//
// s837 point 16 (measured live, 08:03): the resume-composer probe typed into
// `[data-testid='pane-input']` — a selector nothing in the app has ever rendered. `/ui/query`
// answered NOT_FOUND, so the probe's `--with-send` step could only ever fail, whatever the
// launcher did. A selector written twice is a selector that drifts; these are written once, and
// the unit test beside the component checks that the render still carries them.

/** The message composer's textarea. */
export const COMPOSER_TESTID = "composer";

/** The same id as a CSS selector, for `/ui/query` and the e2e driver. */
export const COMPOSER_SELECTOR = `[data-testid='${COMPOSER_TESTID}']`;
