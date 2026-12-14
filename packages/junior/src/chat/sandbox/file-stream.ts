import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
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
      // A relative path is relative to the workspace, as in
      // `writeFileStream`, and not to the image's default directory.
      cwd: SANDBOX_WORKSPACE_ROOT,
    });
    if (moved.exitCode !== 0) {
      throw new Error(
        `Failed to move ${file.path} into place: ${moved.stderr}`,
      );
    }
  } catch (error) {
    await session
      .runCommand({
        cmd: "rm",
        args: ["-f", "--", partial],
        cwd: SANDBOX_WORKSPACE_ROOT,
      })
      .catch(() => undefined);
    throw error;
  }
}
