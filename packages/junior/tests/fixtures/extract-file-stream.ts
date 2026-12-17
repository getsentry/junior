import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tarFileStream } from "@/chat/sandbox/tar";
import type { SandboxFileStream } from "@/chat/sandbox/workspace";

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
          content: await file.open(),
          gid: process.getgid?.() ?? 0,
          mode: 0o644,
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
