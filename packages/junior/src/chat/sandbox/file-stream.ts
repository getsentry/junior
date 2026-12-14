import type {
  SandboxFileStream,
  SandboxSession,
} from "@/chat/sandbox/workspace";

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
    await session
      .runCommand({ cmd: "rm", args: ["-f", "--", partial] })
      .catch(() => undefined);
    throw error;
  }
}
