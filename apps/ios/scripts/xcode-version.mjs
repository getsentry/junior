import { createHash } from "node:crypto";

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
