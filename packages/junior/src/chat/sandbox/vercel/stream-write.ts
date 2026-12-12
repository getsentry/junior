import path from "node:path";
import type { Sandbox } from "@vercel/sandbox";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import type { SandboxFileStream } from "@/chat/sandbox/workspace";
import { FAN_OUT_CONCURRENCY } from "@/fan-out";

type VmSession = ReturnType<Sandbox["currentSession"]>;

// Vercel rejects a request body above about 4.5 MB with 413
// FUNCTION_PAYLOAD_TOO_LARGE, so each upload carries one part of this size.
const PART_BYTES = 4 * 1024 * 1024;

/**
 * Split `content` into parts of `PART_BYTES`; only the last can be shorter.
 * Fails when `content` yields more or fewer than `bytes` bytes.
 */
async function* fileParts(
  content: ReadableStream<Uint8Array>,
  bytes: number,
): AsyncGenerator<Buffer> {
  let total = 0;
  let emitted = 0;
  let part = Buffer.allocUnsafe(Math.min(PART_BYTES, bytes));
  let filled = 0;
  for await (const chunk of content) {
    total += chunk.byteLength;
    if (total > bytes) {
      throw new Error(
        `The file streamed more than the ${bytes} bytes it states.`,
      );
    }
    let offset = 0;
    while (offset < chunk.byteLength) {
      const take = Math.min(part.length - filled, chunk.byteLength - offset);
      part.set(chunk.subarray(offset, offset + take), filled);
      filled += take;
      offset += take;
      if (filled === part.length) {
        yield part;
        emitted += part.length;
        part = Buffer.allocUnsafe(Math.min(PART_BYTES, bytes - emitted));
        filled = 0;
      }
    }
  }
  if (total !== bytes) {
    throw new Error(`The file streamed ${total} bytes, expected ${bytes}.`);
  }
}

async function run(
  session: VmSession,
  cmd: string,
  args: string[],
  signal?: AbortSignal,
): Promise<void> {
  const result = await session.runCommand({ cmd, args, signal });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd} failed in the sandbox: ${await result.stderr()}`);
  }
}

/**
 * Stream one file to a Vercel Sandbox session. Up to `FAN_OUT_CONCURRENCY`
 * parts upload at once, and `dd` writes each part at its offset in the file.
 * So the host holds that many parts, and the sandbox holds the file and that
 * many parts.
 */
export async function writeVercelFileStream(
  session: VmSession,
  file: SandboxFileStream,
  signal?: AbortSignal,
): Promise<void> {
  const target = path.posix.resolve(SANDBOX_WORKSPACE_ROOT, file.path);
  const partsDir = `${target}.parts`;
  const stop = new AbortController();
  const partSignal = signal
    ? AbortSignal.any([signal, stop.signal])
    : stop.signal;
  const writePart = async (part: Buffer, index: number) => {
    const partPath = `${partsDir}/${index}`;
    await session.writeFiles([{ path: partPath, content: part }], {
      signal: partSignal,
    });
    await run(
      session,
      "dd",
      [
        `if=${partPath}`,
        `of=${target}`,
        `bs=${PART_BYTES}`,
        `seek=${index}`,
        "conv=notrunc",
        "status=none",
      ],
      partSignal,
    );
    await run(session, "rm", ["-f", "--", partPath], partSignal);
  };

  const inFlight = new Set<Promise<void>>();
  let failure: { error: unknown } | undefined;
  try {
    await run(session, "mkdir", ["-p", "--", partsDir], signal);
    await run(
      session,
      "truncate",
      ["-s", `${file.bytes}`, "--", target],
      signal,
    );
    let index = 0;
    for await (const part of fileParts(file.content, file.bytes)) {
      const write: Promise<void> = writePart(part, index)
        .catch((error: unknown) => {
          failure ??= { error };
          stop.abort();
        })
        .finally(() => inFlight.delete(write));
      inFlight.add(write);
      index += 1;
      if (inFlight.size >= FAN_OUT_CONCURRENCY) await Promise.race(inFlight);
      if (failure) break;
    }
    await Promise.all(inFlight);
    if (failure) throw failure.error;
  } catch (error) {
    stop.abort();
    await Promise.all(inFlight);
    // The first failed part is the cause; the aborts it caused are not.
    throw failure ? failure.error : error;
  } finally {
    await session
      .runCommand({ cmd: "rm", args: ["-rf", "--", partsDir] })
      .catch(() => undefined);
  }
}
