import http from "node:http";
import { Readable } from "node:stream";
import type { BaseContext } from "@/base-context";

const API_VERSION = "v1.43";
const DEFAULT_SOCKET_PATH = "/var/run/docker.sock";

export class DockerApiError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(`Docker API error status=${statusCode}: ${message}`);
    this.name = "DockerApiError";
    this.statusCode = statusCode;
  }
}

export interface DockerRequest {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "HEAD";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  signal?: AbortSignal | undefined;
}

function dockerSocketPath(app: Pick<BaseContext, "config">): string {
  const { host } = app.config.sandbox.docker;
  if (!host) return DEFAULT_SOCKET_PATH;
  if (!host.startsWith("unix://")) {
    throw new Error(
      `The Docker sandbox provider supports only unix sockets. DOCKER_HOST is ${host}`,
    );
  }
  return host.slice("unix://".length);
}

function requestPath(input: DockerRequest): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  const query = params.toString();
  return `/${API_VERSION}${input.path}${query ? `?${query}` : ""}`;
}

export function dockerStream(
  app: Pick<BaseContext, "config">,
  input: DockerRequest,
): Promise<http.IncomingMessage> {
  input.signal?.throwIfAborted();
  const stream =
    input.body instanceof ReadableStream
      ? Readable.from(input.body)
      : undefined;
  const raw =
    input.body instanceof Uint8Array ? Buffer.from(input.body) : undefined;
  const json =
    input.body !== undefined && !raw && !stream
      ? JSON.stringify(input.body)
      : undefined;
  return new Promise((resolve, reject) => {
    const request = http.request({
      socketPath: dockerSocketPath(app),
      agent: false,
      path: requestPath(input),
      method: input.method ?? "GET",
      headers: {
        ...(json ? { "content-type": "application/json" } : undefined),
        ...(raw || stream
          ? { "content-type": "application/x-tar" }
          : undefined),
      },
      signal: input.signal,
    });
    request.on("response", resolve);
    request.on("error", reject);
    if (stream) {
      stream.on("error", (error) => request.destroy(error));
      stream.pipe(request);
    } else {
      request.end(raw ?? json);
    }
  });
}

export async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    // oxlint-disable-next-line typescript/no-unsafe-argument
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function errorFrom(response: http.IncomingMessage): Promise<never> {
  const body = (await readStream(response)).toString("utf8");
  let message = body.trim() || response.statusMessage || "request failed";
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string") message = parsed.message;
  } catch {}
  throw new DockerApiError(response.statusCode ?? 0, message);
}

export async function dockerRequest(
  app: Pick<BaseContext, "config">,
  input: DockerRequest,
): Promise<Buffer> {
  const response = await dockerStream(app, input);
  if ((response.statusCode ?? 0) >= 400) return await errorFrom(response);
  return await readStream(response);
}

export async function dockerJson<T>(
  app: Pick<BaseContext, "config">,
  input: DockerRequest,
): Promise<T> {
  const body = await dockerRequest(app, input);
  return (body.length > 0 ? JSON.parse(body.toString("utf8")) : {}) as T;
}

export async function dockerOkStream(
  app: Pick<BaseContext, "config">,
  input: DockerRequest,
): Promise<http.IncomingMessage> {
  const response = await dockerStream(app, input);
  if ((response.statusCode ?? 0) >= 400) return await errorFrom(response);
  return response;
}
