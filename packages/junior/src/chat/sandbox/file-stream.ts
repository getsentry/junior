import type {
  SandboxFileStream,
  SandboxSession,
} from "@/chat/sandbox/workspace";

/**
 * Stream a file next to `path`, then move it into place. So a failed write,
 * such as a download that ends early, leaves any earlier file unchanged.
 */
export async function replaceFileFromStream(
  session: Pick<SandboxSession, "runCommand" | "writeFileStream">,
  file: SandboxFileStream,
): Promise<void> {
  const partial = `${file.path}.partial`;
  try {
    await session.writeFileStream({ ...file, path: partial });
    const moved = await session.runCommand({
      cmd: "mv",
      args: ["-f", "--", partial, file.path],
    });
    if (moved.exitCode !== 0) {
      throw new Error(
        `Failed to move ${file.path} into place: ${moved.stderr}`,
      );
    }
  } catch (error) {
    // The write failure is the one to report, so the cleanup result is
    // ignored.
    await session
      .runCommand({ cmd: "rm", args: ["-f", "--", partial] })
      .catch(() => undefined);
    throw error;
  }
}
