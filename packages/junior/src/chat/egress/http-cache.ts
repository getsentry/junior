import type { AppContext } from "@/app/context-types";
import { createHash } from "node:crypto";
import { type CacheEntry, type CacheStore, fetchWithCache } from "@sentry/http";
import { createBodyCodec } from "@sentry/http/codec";
import * as z from "zod";

const RETAIN_MS = 6 * 60 * 60_000;

const MAX_STORED_BODY_BYTES = 256 * 1024;

const codec = createBodyCodec();

const storedEntrySchema = z.object({
  url: z.string(),
  identity: z.string(),
  status: z.number(),
  headers: z.record(z.string(), z.string()),
  body: z.object({
    bytes: z.string(),
    encoding: z.enum(["zstd", "br", "identity"]),
    dictId: z.string().optional(),
    rawSize: z.number(),
  }),
  policy: z.unknown(),
  createdAt: z.number(),
});

export interface HttpCacheRead {
  scope: string;
  staleIfError: boolean;
  ttlMs: number;
  request: Request;
  send(headers: Record<string, string>): Promise<Response>;
  onStale?(storedAtMs: number): void;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stateKey(key: string): string {
  return `junior:http-cache:${key}`;
}

function createStateCacheStore(app: Pick<AppContext, "state">): CacheStore {
  const state = app.state;
  return {
    async get(key) {
      const stored = storedEntrySchema.safeParse(
        await state.get(stateKey(key)),
      );
      if (!stored.success) return undefined;
      const { body, policy, ...entry } = stored.data;
      return {
        ...entry,
        body: { ...body, bytes: Buffer.from(body.bytes, "base64") },
        policy,
      } satisfies CacheEntry;
    },
    async set(key, entry, ttlMs) {
      if (entry.body.bytes.byteLength > MAX_STORED_BODY_BYTES) {
        await state.delete(stateKey(key));
        return;
      }
      const bytes = Buffer.from(entry.body.bytes).toString("base64");
      await state.set(
        stateKey(key),
        { ...entry, body: { ...entry.body, bytes } },
        ttlMs,
      );
    },
    async delete(key) {
      await state.delete(stateKey(key));
    },
  };
}

export async function readThroughHttpCache(
  app: Pick<AppContext, "state">,
  read: HttpCacheRead,
): Promise<Response> {
  const accept = read.request.headers.get("accept") ?? "";
  return await fetchWithCache({
    store: createStateCacheStore(app),
    codec,
    identity: sha256(read.scope),
    url: read.request.url,
    key: sha256(JSON.stringify([read.scope, read.request.url, accept])),
    ...(accept ? { requestHeaders: { accept } } : undefined),
    send: read.send,
    ttlMs: read.ttlMs,
    maxTtlMs: read.ttlMs,
    retainMs: RETAIN_MS,
    staleIfError: read.staleIfError,
    ...(read.onStale ? { onStale: read.onStale } : undefined),
  });
}
