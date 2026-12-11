import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { unpackFirstFile } from "@/chat/sandbox/tar";
import { createTestAppContext } from "../../fixtures/app-context";
import { fakeVercelSandboxProvider } from "../../fixtures/vercel-sandbox";

const STARTED_AT = new Date("2026-01-01T00:00:00Z");
const MIB = 1024 * 1024;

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

/** A Vercel session whose SDK API client records each request. */
async function vercelSession(status: number | "unreachable" = 200) {
  const uploads: Array<{ body: Buffer; init: RequestInit; path: string }> = [];
  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (status === "unreachable") throw new Error("connect ECONNREFUSED");
    uploads.push({
      body: Buffer.from(await new Response(init.body).arrayBuffer()),
      init,
      path,
    });
    return new Response(status === 200 ? "{}" : "denied", { status });
  });
  const session = {
    createdAt: STARTED_AT,
    ensureClient: async () => ({ request }),
    runCommand: vi.fn(async () => ({
      exitCode: 0,
      stderr: async () => "",
      stdout: async () => "",
    })),
    sessionId: "sbx_stream_session",
    startedAt: STARTED_AT,
    timeout: 60_000,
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
    session: await app.sandboxProvider.getSession({ name: "sbx_stream" }),
    uploads,
  };
}

describe("writeFileStream on Vercel", () => {
  it("sends the file as one gzip tar upload with no retry", async () => {
    const { session, uploads } = await vercelSession();

    await session.writeFileStream({
      bytes: 3 * MIB,
      content: chunked(3),
      path: ".junior/attachments/a1/clip.mp4",
    });

    expect(uploads).toHaveLength(1);
    const [upload] = uploads;
    expect(upload?.path).toBe(
      "/v2/sandboxes/sessions/sbx_stream_session/fs/write",
    );
    expect(upload?.init).toMatchObject({
      duplex: "half",
      headers: { "content-type": "application/gzip", "x-cwd": "/" },
      method: "POST",
      retry: { retries: 0 },
    });
    const archive = gunzipSync(upload!.body);
    expect(archive.subarray(0, 100).toString("utf8")).toContain(
      "vercel/sandbox/.junior/attachments/a1/clip.mp4",
    );
    expect(
      unpackFirstFile(archive)?.equals(
        Buffer.concat([1, 2, 3].map((fill) => Buffer.alloc(MIB, fill))),
      ),
    ).toBe(true);
  });

  it("fails when the stream is shorter than it states", async () => {
    const { session } = await vercelSession();

    await expect(
      session.writeFileStream({
        bytes: 4 * MIB,
        content: chunked(3),
        path: "clip.mp4",
      }),
    ).rejects.toThrow(
      `The file streamed ${3 * MIB} bytes, expected ${4 * MIB}.`,
    );
  });

  it("reports a failed request, not the archive it cut short", async () => {
    const { session } = await vercelSession("unreachable");

    await expect(
      session.writeFileStream({ bytes: MIB, content: chunked(1), path: "a" }),
    ).rejects.toThrow("connect ECONNREFUSED");
  });

  it("reports the status of a refused upload", async () => {
    const { session } = await vercelSession(403);

    await expect(
      session.writeFileStream({ bytes: MIB, content: chunked(1), path: "a" }),
    ).rejects.toThrow("Failed to write a: status 403");
  });
});
