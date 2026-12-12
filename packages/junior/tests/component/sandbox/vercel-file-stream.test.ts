import { describe, expect, it, vi } from "vitest";
import { createTestAppContext } from "../../fixtures/app-context";
import { fakeVercelSandboxProvider } from "../../fixtures/vercel-sandbox";

const STARTED_AT = new Date("2026-01-01T00:00:00Z");
const MIB = 1024 * 1024;
const TARGET = "/vercel/sandbox/.junior/attachments/a1/clip.mp4";

/** A body that yields `count` one-MiB chunks, each filled with its index. */
function chunked(count: number): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index === count) controller.close();
      else controller.enqueue(Buffer.alloc(MIB, (index += 1)));
    },
  });
}

function expected(count: number): Buffer {
  return Buffer.concat(
    Array.from({ length: count }, (_, index) => Buffer.alloc(MIB, index + 1)),
  );
}

/** Options of a `dd` command, such as `seek`, by name. */
function ddOptions(args: string[]): Map<string, string> {
  return new Map(
    args.flatMap((arg) => {
      const [name, value] = arg.split("=");
      return name && value !== undefined ? [[name, value]] : [];
    }),
  );
}

/**
 * A Vercel session whose files live in memory. Its commands do what the
 * stream write runs in the sandbox: mkdir, truncate, dd, and rm.
 */
async function vercelSession(options: { failUpload?: number } = {}) {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>();
  let uploads = 0;
  let active = 0;
  let maxActive = 0;
  const writeFiles = vi.fn(
    async (writes: Array<{ content: Buffer; path: string }>) => {
      const upload = uploads++;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (upload === options.failUpload) {
        throw new Error("Request Entity Too Large");
      }
      for (const write of writes) files.set(write.path, write.content);
    },
  );
  const runCommand = vi.fn(
    async ({ args, cmd }: { args: string[]; cmd: string }) => {
      const operands = args.filter((arg) => !arg.startsWith("-"));
      if (cmd === "mkdir") dirs.add(operands[0]!);
      if (cmd === "truncate") files.set(args.at(-1)!, Buffer.alloc(+args[1]!));
      if (cmd === "dd") {
        const dd = ddOptions(args);
        const part = files.get(dd.get("if")!)!;
        const target = files.get(dd.get("of")!)!;
        part.copy(target, Number(dd.get("seek")) * Number(dd.get("bs")));
      }
      if (cmd === "rm") {
        for (const operand of operands) {
          files.delete(operand);
          for (const key of files.keys()) {
            if (key.startsWith(`${operand}/`)) files.delete(key);
          }
          dirs.delete(operand);
        }
      }
      return { exitCode: 0, stderr: async () => "", stdout: async () => "" };
    },
  );
  const session = {
    createdAt: STARTED_AT,
    runCommand,
    sessionId: "sbx_stream_session",
    startedAt: STARTED_AT,
    timeout: 60_000,
    writeFiles,
  };
  const get = vi.fn();
  get.mockResolvedValue({
    currentSession: () => session,
    name: "sbx_stream",
    persistent: false,
  });
  const app = createTestAppContext({
    sandboxProvider: fakeVercelSandboxProvider({ create: vi.fn(), get }),
  });
  return {
    dirs,
    files,
    maxActive: () => maxActive,
    session: await app.sandboxProvider.getSession({ name: "sbx_stream" }),
    writeFiles,
  };
}

describe("writeFileStream on Vercel", () => {
  it("uploads 4 MiB parts and writes each at its offset", async () => {
    const { dirs, files, session, writeFiles } = await vercelSession();

    await session.writeFileStream({
      bytes: 9 * MIB,
      content: chunked(9),
      path: ".junior/attachments/a1/clip.mp4",
    });

    expect(
      writeFiles.mock.calls.map(([writes]) =>
        writes.map((write) => [write.path, write.content.length]),
      ),
    ).toEqual([
      [[`${TARGET}.parts/0`, 4 * MIB]],
      [[`${TARGET}.parts/1`, 4 * MIB]],
      [[`${TARGET}.parts/2`, MIB]],
    ]);
    expect(files.get(TARGET)?.equals(expected(9))).toBe(true);
    expect([...files.keys()]).toEqual([TARGET]);
    expect(dirs.size).toBe(0);
  });

  it("uploads at most 8 parts at once", async () => {
    const { files, maxActive, session } = await vercelSession();

    await session.writeFileStream({
      bytes: 48 * MIB,
      content: chunked(48),
      path: ".junior/attachments/a1/clip.mp4",
    });

    expect(maxActive()).toBe(8);
    expect(files.get(TARGET)?.equals(expected(48))).toBe(true);
  });

  it("fails when the stream is shorter than it states", async () => {
    const { files, session } = await vercelSession();

    await expect(
      session.writeFileStream({
        bytes: 4 * MIB,
        content: chunked(3),
        path: "clip.mp4",
      }),
    ).rejects.toThrow(
      `The file streamed ${3 * MIB} bytes, expected ${4 * MIB}.`,
    );
    expect([...files.keys()].filter((key) => key.includes(".parts"))).toEqual(
      [],
    );
  });

  it("reports the failed upload and removes the parts", async () => {
    const { files, session, writeFiles } = await vercelSession({
      failUpload: 1,
    });

    await expect(
      session.writeFileStream({
        bytes: 40 * MIB,
        content: chunked(40),
        path: ".junior/attachments/a1/clip.mp4",
      }),
    ).rejects.toThrow("Request Entity Too Large");
    expect(writeFiles.mock.calls.length).toBeLessThan(10);
    expect([...files.keys()].filter((key) => key.includes(".parts"))).toEqual(
      [],
    );
  });
});
