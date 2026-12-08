import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Skip unrelated tests only for an ordinary, nonempty iOS-only main push. */
export function isIosOnlyPush(event, cwd = process.cwd()) {
  if (
    event.ref !== "refs/heads/main" ||
    event.created !== false ||
    event.deleted !== false ||
    event.forced !== false
  ) {
    return false;
  }
  for (const sha of [event.before, event.after]) {
    assert.match(sha, /^[a-f0-9]{40}$/);
    if (/^0+$/.test(sha)) return false;
  }

  // Compare both trees, not just the last commit. Disabling rename detection
  // keeps a move from outside apps/ios from hiding its deleted source path.
  const paths = execFileSync(
    "git",
    [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--name-only",
      "-z",
      event.before,
      event.after,
      "--",
    ],
    { cwd, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  return (
    paths.length > 0 && paths.every((path) => path.startsWith("apps/ios/"))
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `ios_only=${isIosOnlyPush(event)}\n`,
  );
}
