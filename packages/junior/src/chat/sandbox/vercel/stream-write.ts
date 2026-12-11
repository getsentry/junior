import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import zlib from "node:zlib";
import { APIError, type Sandbox } from "@vercel/sandbox";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import { tarFileStream } from "@/chat/sandbox/tar";
import type { SandboxFileStream } from "@/chat/sandbox/workspace";

type VmSession = ReturnType<Sandbox["currentSession"]>;

/** The request call of the SDK's API client. */
interface SdkApiClient {
  request(
    path: string,
    params: Omit<RequestInit, "body"> & {
      body: NodeReadableStream;
      duplex: "half";
      retry: { retries: number };
    },
  ): Promise<Response>;
}

// Workaround: `writeFiles` in `@vercel/sandbox` 4.0.0 loads the whole archive
// into memory before it sends it, and 5.x streams only a file on the host's
// disk. So this sends the archive through the session's own API client, which
// owns auth and token refresh. Remove it when `writeFiles` takes a stream.
async function sdkApiClient(session: VmSession): Promise<SdkApiClient> {
  // `ensureClient` is private in the SDK's types.
  const internal: object = session;
  const client: unknown =
    "ensureClient" in internal && typeof internal.ensureClient === "function"
      ? await internal.ensureClient.call(session)
      : undefined;
  if (!isSdkApiClient(client)) {
    throw new Error(
      "@vercel/sandbox changed its API client, so files cannot stream to the sandbox.",
    );
  }
  return client;
}

function isSdkApiClient(value: unknown): value is SdkApiClient {
  return (
    typeof value === "object" &&
    value !== null &&
    "request" in value &&
    typeof value.request === "function"
  );
}

/**
 * Stream one file to a Vercel Sandbox session as one gzip tar upload, the
 * format of the SDK's `writeFiles`. The gzip stores the bytes uncompressed:
 * deflate runs at about 35 MiB/s on files that are already compressed, such
 * as video, which would cap the write speed.
 */
export async function writeVercelFileStream(
  session: VmSession,
  file: SandboxFileStream,
  signal?: AbortSignal,
): Promise<void> {
  const client = await sdkApiClient(session);
  const archive = tarFileStream({
    bytes: file.bytes,
    content: file.content,
    gid: 0,
    mode: file.mode ?? 0o644,
    path: path.posix
      .resolve(SANDBOX_WORKSPACE_ROOT, file.path)
      .replace(/^\/+/, ""),
    uid: 0,
  });
  const gzip = zlib.createGzip({ level: zlib.constants.Z_NO_COMPRESSION });
  // A packing failure, such as a wrong length, also fails the upload. It is
  // the cause to report. Each failure path destroys `gzip` with its own error,
  // so `packError` holds whichever failed first.
  let packError: unknown;
  const packing = pipeline(Readable.from(archive), gzip).catch(
    (error: unknown) => {
      packError = error;
    },
  );
  const fail = async (error: Error): Promise<never> => {
    gzip.destroy(error);
    await packing;
    throw packError ?? error;
  };
  let response: Response;
  try {
    response = await client.request(
      `/v2/sandboxes/sessions/${session.sessionId}/fs/write`,
      {
        method: "POST",
        headers: { "content-type": "application/gzip", "x-cwd": "/" },
        body: Readable.toWeb(gzip),
        duplex: "half",
        // A stream can be read once, so a retry would send an empty body.
        retry: { retries: 0 },
        ...(signal ? { signal } : undefined),
      },
    );
  } catch (error) {
    return await fail(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    return await fail(
      new APIError(response, {
        message: `Failed to write ${file.path}: status ${response.status}`,
        text,
      }),
    );
  }
  await packing;
  if (packError) throw packError;
}
