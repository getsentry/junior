/**
 * `actions/github-script` step that sets the `version` output to a short hash
 * of `xcodebuild -version`. A cache of compiled `.swiftmodule` files keys on
 * it, because a compiler reads only modules that its own version wrote.
 */

import { createHash } from "node:crypto";

/** Hash the Xcode version and build, and set the `version` output. */
export async function writeXcodeVersion({ core, exec }) {
  const { stdout } = await exec.getExecOutput("xcodebuild", ["-version"], {
    silent: true,
  });
  core.info(stdout.trim());
  core.setOutput(
    "version",
    createHash("sha256").update(stdout).digest("hex").slice(0, 12),
  );
}
