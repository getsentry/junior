import assert from "node:assert/strict";
import { test } from "node:test";
import {
  juniorPackages,
  scanReleaseBody,
  syncReleaseAgeExclude,
  versionsBetween,
} from "../skills/self-update/scripts/self-update.mjs";

test("juniorPackages keeps each dependency's section", () => {
  assert.deepEqual(
    juniorPackages({
      dependencies: { "@sentry/junior": "1.0.0", "@sentry/node": "9.0.0" },
      devDependencies: { "@sentry/junior-github": "1.0.0" },
    }),
    [
      { name: "@sentry/junior", section: "dependencies", version: "1.0.0" },
      {
        name: "@sentry/junior-github",
        section: "devDependencies",
        version: "1.0.0",
      },
    ],
  );
});

test("versionsBetween excludes the old version and prereleases", () => {
  assert.deepEqual(
    versionsBetween(
      ["0.9.0", "0.10.0", "0.10.1-beta.1", "0.11.0", "0.12.0", "0.9.10"],
      "0.9.10",
      "0.11.0",
    ),
    ["0.10.0", "0.11.0"],
  );
});

test("scanReleaseBody flags breaking syntax only", () => {
  const body = [
    "### Breaking Changes 🛠",
    "",
    "- (build) Split botName from botSlackName",
    "",
    "#### Core",
    "",
    "- Remove the old hook",
    "",
    "### New Features ✨",
    "",
    "- feat(api)!: Drop v1 routes",
    "- Add a plugins option to createApp",
    "- Mention breaking changes in prose",
  ].join("\n");
  assert.deepEqual(scanReleaseBody(body), {
    breaking: [
      "- (build) Split botName from botSlackName",
      "- Remove the old hook",
      "- feat(api)!: Drop v1 routes",
    ],
    config_candidates: ["- Add a plugins option to createApp"],
  });
});

test("syncReleaseAgeExclude appends only uncovered packages", () => {
  const text = [
    "minimumReleaseAge: 1440",
    "minimumReleaseAgeExclude:",
    '  - "@sentry/junior"',
    "  - '@sentry/junior-g*'",
    "overrides:",
    "  zod: $zod",
  ].join("\n");
  const result = syncReleaseAgeExclude(text, [
    "@sentry/junior",
    "@sentry/junior-github",
    "@sentry/junior-linear",
  ]);
  assert.deepEqual(result.added, ["@sentry/junior-linear"]);
  assert.equal(
    result.text,
    [
      "minimumReleaseAge: 1440",
      "minimumReleaseAgeExclude:",
      '  - "@sentry/junior"',
      "  - '@sentry/junior-g*'",
      '  - "@sentry/junior-linear"',
      "overrides:",
      "  zod: $zod",
    ].join("\n"),
  );
  assert.deepEqual(syncReleaseAgeExclude("other: 1", ["x"]).added, []);
});
