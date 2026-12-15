/** Read a build output from an artifact checkout's sandbox. */
import path from "node:path";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { mapBounded } from "@/fan-out";
import { logTail } from "./checkout";
import { GIT_TIMEOUT_MS } from "./tool-support";
import type { BuiltFile } from "./upload";

/**
 * Read every file under the build output directory `dir`, by its path
 * relative to `dir`. `name` names the directory in errors. Throws a
 * ToolInputError when the output has a symbolic link or cannot be read.
 */
export async function readBuildOutput(
  workspace: Pick<SandboxWorkspace, "readFileToBuffer" | "runCommand">,
  dir: string,
  name: string,
): Promise<BuiltFile[]> {
  const find = (type: string) =>
    workspace.runCommand({
      args: [dir, "-type", type],
      cmd: "find",
      timeoutMs: GIT_TIMEOUT_MS,
    });
  // Files are read by path, so a link could point outside the build.
  const links = await find("l");
  if (links.exitCode !== 0 || links.stdout.trim()) {
    throw new ToolInputError(
      `The build output has symbolic links, which cannot publish:\n${links.stdout.trim()}`,
      { reason: "artifact_build_links" },
    );
  }
  const listed = await find("f");
  if (listed.exitCode !== 0) {
    throw new ToolInputError(
      `Could not list the build output in ${name}/. Publish again.\n${logTail(listed)}`,
      { reason: "artifact_build_unreadable" },
    );
  }
  const paths = listed.stdout
    .split("\n")
    .filter(Boolean)
    .map((listedPath) => path.posix.relative(dir, listedPath));
  return await mapBounded(paths, async (filePath): Promise<BuiltFile> => {
    const body = await workspace.readFileToBuffer({
      path: path.posix.join(dir, filePath),
    });
    if (!body) {
      throw new ToolInputError(
        `${name}/${filePath} disappeared while publishing. Publish again.`,
        { reason: "artifact_build_unreadable" },
      );
    }
    return { body, path: filePath };
  });
}
