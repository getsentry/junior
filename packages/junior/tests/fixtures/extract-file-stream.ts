import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tarFileStream } from "@/chat/sandbox/tar";
import type { SandboxFileStream } from "@/chat/sandbox/workspace";

/**
 * Write a streamed file to the absolute host path `target` the way a sandbox
 * file API does: send it as a tar archive to `tar -x`.
 */
export async function extractFileStream(
  target: string,
  file: SandboxFileStream,
): Promise<void> {
  const tar = spawn("tar", ["-x", "-f", "-", "-C", "/"], {
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  tar.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const exited = once(tar, "close");
  try {
    await pipeline(
      Readable.from(
        tarFileStream({
          bytes: file.bytes,
          content: file.content,
          gid: process.getgid?.() ?? 0,
          mode: file.mode ?? 0o644,
          path: target.replace(/^\/+/, ""),
          uid: process.getuid?.() ?? 0,
        }),
      ),
      tar.stdin,
    );
  } catch (error) {
    tar.kill();
    await exited;
    throw error;
  }
  const [code] = (await exited) as [number | null];
  if (code !== 0) throw new Error(`tar -x failed: ${stderr}`);
}
